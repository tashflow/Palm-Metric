import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FirebaseApp, FirebaseOptions } from 'firebase/app';
import type { GoogleAuthProvider, User } from 'firebase/auth';
import {
  activeFirestoreDatabaseId,
  activeProjectId,
  assertExpectedFirebaseProjectId,
  EXPECTED_FIREBASE_PROJECT_ID,
  EXPECTED_FIRESTORE_DATABASE_ID,
  ensureGuestFirebaseSession,
  FirebaseProjectIdentityError,
  initializeVerifiedFirebaseApp,
  signInAsGuest,
  signInWithGooglePreservingGuest,
  type FirebaseAppBootstrapAdapter,
  type GoogleSignInAdapter,
} from '../src/lib/firebase';
import { buildCustomerOrderRequestPayload } from '../src/lib/firestoreSync';

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message} (expected=${JSON.stringify(expected)}, actual=${JSON.stringify(actual)})`,
    );
  }
}

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name}`);
    console.error(err instanceof Error ? err.stack || err.message : String(err));
  }
}

function makeFakeApp(projectId: unknown): FirebaseApp {
  return {
    name: '[DEFAULT]',
    options: { projectId } as FirebaseOptions,
  } as unknown as FirebaseApp;
}

function assertNonSecretIdentityError(err: unknown, context: string): void {
  if (!(err instanceof FirebaseProjectIdentityError)) {
    throw new Error(`Assertion failed: ${context}: throws FirebaseProjectIdentityError`);
  }
  const msg = err.message;
  assert(
    msg.includes('palm-metric-app'),
    `${context}: error message states expected project ID`,
  );
  assert(
    !/AIza|apiKey|token|credential|password|secret/i.test(msg),
    `${context}: error message must not leak API keys, tokens, or credentials`,
  );
}

async function main() {
  console.log('Running Stage 04O.38 Runtime Identity Guard & Regression Suite...');

  await runTest('1. Correct project ID is accepted and initialized app targets default database', () => {
    assertEqual(EXPECTED_FIREBASE_PROJECT_ID, 'palm-metric-app', 'Expected project ID constant');
    assertEqual(EXPECTED_FIRESTORE_DATABASE_ID, '(default)', 'Expected Firestore database ID constant');
    assertEqual(activeProjectId, 'palm-metric-app', 'Active exported project ID is palm-metric-app');
    assertEqual(activeFirestoreDatabaseId, '(default)', 'Active exported Firestore DB is (default)');

    assertExpectedFirebaseProjectId('palm-metric-app');

    let initCalls = 0;
    const adapter: FirebaseAppBootstrapAdapter = {
      getApps: () => [],
      getApp: () => {
        throw new Error('getApp should not be called when no app exists');
      },
      initializeApp: (cfg) => {
        initCalls += 1;
        return makeFakeApp(cfg.projectId);
      },
    };
    const app = initializeVerifiedFirebaseApp({ projectId: 'palm-metric-app' }, adapter);
    assertEqual(initCalls, 1, 'initializeApp called once when no app exists');
    assertEqual(app.options.projectId, 'palm-metric-app', 'Initialized app retains expected project ID');
  });

  await runTest('2. Incorrect project IDs are rejected before app initialization and with non-secret error', () => {
    const badIds = [
      'demo-palm-metric-qa',
      'universal-nomad-kwpgt',
      'PALM-METRIC-APP',
      'palm-metric-app ',
      ' palm-metric-app',
      'palm-metric-staging',
    ];

    for (const badId of badIds) {
      let caughtDirect: unknown = null;
      try {
        assertExpectedFirebaseProjectId(badId);
      } catch (err) {
        caughtDirect = err;
      }
      assertNonSecretIdentityError(caughtDirect, `direct(${JSON.stringify(badId)})`);

      let initCalls = 0;
      const adapter: FirebaseAppBootstrapAdapter = {
        getApps: () => [],
        getApp: () => makeFakeApp(badId),
        initializeApp: () => {
          initCalls += 1;
          return makeFakeApp(badId);
        },
      };
      let caughtInit: unknown = null;
      try {
        initializeVerifiedFirebaseApp({ projectId: badId }, adapter);
      } catch (err) {
        caughtInit = err;
      }
      assertEqual(initCalls, 0, `initializeApp must NOT run for ${JSON.stringify(badId)}`);
      assertNonSecretIdentityError(caughtInit, `init(${JSON.stringify(badId)})`);
    }
  });

  await runTest('3. Missing project ID is rejected cleanly', () => {
    for (const missing of [undefined, null]) {
      let caught: unknown = null;
      try {
        assertExpectedFirebaseProjectId(missing);
      } catch (err) {
        caught = err;
      }
      assertNonSecretIdentityError(caught, `missing(${String(missing)})`);
      assert(
        caught instanceof Error && caught.message.toLowerCase().includes('missing or empty'),
        `missing(${String(missing)}) reports missing or empty`,
      );

      let initCalls = 0;
      const adapter: FirebaseAppBootstrapAdapter = {
        getApps: () => [],
        getApp: () => makeFakeApp(undefined),
        initializeApp: () => {
          initCalls += 1;
          return makeFakeApp(undefined);
        },
      };
      let caughtInit: unknown = null;
      try {
        initializeVerifiedFirebaseApp(
          (missing === undefined ? {} : { projectId: missing }) as unknown as FirebaseOptions,
          adapter,
        );
      } catch (err) {
        caughtInit = err;
      }
      assertEqual(initCalls, 0, 'initializeApp must NOT run when projectId is missing');
      assertNonSecretIdentityError(caughtInit, `init-missing(${String(missing)})`);
    }
  });

  await runTest('4. Empty and whitespace-only project IDs are rejected cleanly', () => {
    for (const emptyId of ['', ' ', '   \t\n  ']) {
      let caught: unknown = null;
      try {
        assertExpectedFirebaseProjectId(emptyId);
      } catch (err) {
        caught = err;
      }
      assertNonSecretIdentityError(caught, `empty(${JSON.stringify(emptyId)})`);
      assert(
        caught instanceof Error && caught.message.toLowerCase().includes('missing or empty'),
        `empty(${JSON.stringify(emptyId)}) reports missing or empty`,
      );
    }
  });

  await runTest('5. Existing Firebase app reuse is safe and fails closed on mismatched existing app', () => {
    const validExisting = makeFakeApp('palm-metric-app');
    let initCalls = 0;
    let getAppCalls = 0;
    const validAdapter: FirebaseAppBootstrapAdapter = {
      getApps: () => [validExisting],
      getApp: () => {
        getAppCalls += 1;
        return validExisting;
      },
      initializeApp: () => {
        initCalls += 1;
        return makeFakeApp('palm-metric-app');
      },
    };
    const reused = initializeVerifiedFirebaseApp({ projectId: 'palm-metric-app' }, validAdapter);
    assert(reused === validExisting, 'Reuses existing verified Firebase app instance');
    assertEqual(getAppCalls, 1, 'getApp called once when existing app is present');
    assertEqual(initCalls, 0, 'initializeApp skipped when existing app is reused');

    const badExisting = makeFakeApp('demo-palm-metric-qa');
    const badAdapter: FirebaseAppBootstrapAdapter = {
      getApps: () => [badExisting],
      getApp: () => badExisting,
      initializeApp: () => {
        initCalls += 1;
        return makeFakeApp('palm-metric-app');
      },
    };
    let caughtExistingMismatch: unknown = null;
    try {
      initializeVerifiedFirebaseApp({ projectId: 'palm-metric-app' }, badAdapter);
    } catch (err) {
      caughtExistingMismatch = err;
    }
    assertNonSecretIdentityError(caughtExistingMismatch, 'existing-app-mismatch');
    assertEqual(initCalls, 0, 'initializeApp not called on existing app identity mismatch');

    const missingExisting = makeFakeApp('');
    const missingAdapter: FirebaseAppBootstrapAdapter = {
      getApps: () => [missingExisting],
      getApp: () => missingExisting,
      initializeApp: () => makeFakeApp('palm-metric-app'),
    };
    let caughtExistingEmpty: unknown = null;
    try {
      initializeVerifiedFirebaseApp({ projectId: 'palm-metric-app' }, missingAdapter);
    } catch (err) {
      caughtExistingEmpty = err;
    }
    assertNonSecretIdentityError(caughtExistingEmpty, 'existing-app-empty');
  });

  await runTest('6. Static guards confirm firebase.ts runs check before services, uses default DB, and has no projectId env override', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf8');
    const initIdx = src.indexOf('const app = initializeVerifiedFirebaseApp(firebaseConfig);');
    const dbIdx = src.indexOf('export const db = getFirestore(app);');
    const authIdx = src.indexOf('export const auth = getAuth(app);');
    const storageIdx = src.indexOf('export const storage = getStorage(app);');

    assert(initIdx > 0, 'initializeVerifiedFirebaseApp call present');
    assert(dbIdx > initIdx, 'getFirestore(app) runs after identity check');
    assert(authIdx > initIdx, 'getAuth(app) runs after identity check');
    assert(storageIdx > initIdx, 'getStorage(app) runs after identity check');
    assert(!src.includes('firebase/functions'), 'Spark customer app has no Firebase Functions SDK import');
    assert(!src.includes('getFunctions('), 'Spark customer app does not initialize Cloud Functions');
    assert(
      !/getFirestore\s*\(\s*app\s*,/.test(src),
      'getFirestore must not pass a named database ID override',
    );
    assert(
      !/VITE_FIREBASE_PROJECT_ID|process\.env\.FIREBASE_PROJECT_ID/i.test(src),
      'No environment variable override for expected Production project ID',
    );
  });

  await runTest('7. Service worker identity check targets palm-metric-app and fails closed before messaging()', () => {
    const swSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'public/firebase-messaging-sw.js'),
      'utf8',
    );
    assert(
      swSrc.includes("const EXPECTED_FIREBASE_PROJECT_ID = 'palm-metric-app';"),
      'Service worker pins expected project ID to palm-metric-app',
    );
    const configCheckIdx = swSrc.indexOf(
      'if (firebaseConfig.projectId !== EXPECTED_FIREBASE_PROJECT_ID)',
    );
    const initIdx = swSrc.indexOf('firebase.initializeApp(firebaseConfig)');
    const postCheckIdx = swSrc.indexOf(
      'if (!app || !app.options || app.options.projectId !== EXPECTED_FIREBASE_PROJECT_ID)',
    );
    const messagingIdx = swSrc.indexOf('firebase.messaging(app)');

    assert(configCheckIdx > 0, 'Pre-init projectId check present in service worker');
    assert(initIdx > configCheckIdx, 'initializeApp runs after pre-init check');
    assert(postCheckIdx > initIdx, 'Post-init/reuse projectId check present in service worker');
    assert(messagingIdx > postCheckIdx, 'messaging(app) runs after identity check');
    assert(
      swSrc.includes('firebase.apps && firebase.apps.length > 0'),
      'Service worker safely reuses existing compat Firebase app',
    );
    assert(
      !/console\.(log|warn|error).*apiKey|console\.(log|warn|error).*token/i.test(swSrc),
      'Service worker does not log API keys or tokens',
    );
  });

  await runTest('8. Guest auth exports and Google linking preservation remain intact', async () => {
    assert(typeof ensureGuestFirebaseSession === 'function', 'ensureGuestFirebaseSession exported');
    assert(typeof signInAsGuest === 'function', 'signInAsGuest exported');

    const guestUser = {
      uid: 'guest_04o38_uid',
      isAnonymous: true,
      emailVerified: false,
      email: null,
      displayName: null,
      providerData: [],
    } as unknown as User;
    let linkCalls = 0;
    let popupCalls = 0;

    const adapter: GoogleSignInAdapter = {
      getCurrentUser: () => guestUser,
      createProvider: () => ({}) as GoogleAuthProvider,
      linkWithPopup: async (user) => {
        linkCalls += 1;
        return {
          user: { ...user, isAnonymous: false, email: 'linked@example.com' } as User,
        };
      },
      signInWithPopup: async () => {
        popupCalls += 1;
        return { user: { uid: 'wrong_uid' } as User };
      },
    };

    const linked = await signInWithGooglePreservingGuest(adapter);
    assertEqual(linkCalls, 1, 'linkWithPopup called once for anonymous user');
    assertEqual(popupCalls, 0, 'signInWithPopup not called for anonymous user');
    assertEqual(linked.uid, 'guest_04o38_uid', 'Guest UID preserved after Google link');
  });

  await runTest('9. Customer checkout contract remains unchanged after identity guard remediation', () => {
    const payload = buildCustomerOrderRequestPayload(
      {
        orderType: 'pickup',
        customerName: 'Noura',
        customerPhone: '0551234567',
        orderNote: 'Pickup counter',
        lang: 'en',
        idempotencyKey: 'idem_04o38_guard',
        items: [
          {
            itemId: 'v60-ethiopia',
            name: 'V60 Ethiopia',
            quantity: 1,
            temperature: 'Hot',
            selectedCustomizations: [{ groupId: 'legacy-milk', optionId: 'coconut' }],
          },
        ],
      },
      'uid_04o38_cust',
      'req_04o38_guard_01',
    );
    const raw = payload as unknown as Record<string, unknown>;
    assertEqual(payload.status, 'pending_review', 'status remains pending_review');
    assertEqual(payload.reviewStatus, 'unreviewed', 'reviewStatus remains unreviewed');
    assertEqual(payload.orderType, 'pickup', 'orderType remains pickup');
    assertEqual(payload.currency, 'SAR', 'currency remains SAR');
    assert(!('auditTrail' in raw), 'auditTrail still omitted on Customer create');
    assert(!('selectedByGroup' in payload.items[0]), 'selectedByGroup still omitted on Customer create');
    assertEqual(payload.items[0].selectedCustomizations?.length, 1, 'selectedCustomizations preserved');
    assert(!('total' in raw) && !('totalBill' in raw) && !('price' in payload.items[0]), 'Zero-price payload preserved');
    assert(typeof payload.payloadHash === 'string' && payload.payloadHash.length >= 8, 'payloadHash preserved');
    assertEqual(payload.idempotencyKey, 'idem_04o38_guard', 'idempotencyKey preserved');
  });

  await runTest('10. Candidate Rules SHA-256 and exact byte size remain verified', () => {
    const rulesPath = path.resolve(process.cwd(), 'firestore.unified.candidate.rules');
    const buf = fs.readFileSync(rulesPath);
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    assertEqual(buf.byteLength, 54448, 'Candidate Rules byte size equals 54,448');
    assertEqual(
      hash,
      '041ace2698c868d9d502dc5a79b91948612c20251deb877f8b5bc3e68674a4eb',
      'Candidate Rules SHA-256 matches Stage 04O.53 baseline',
    );
  });

  console.log(`\nStage 04O.38 Runtime Identity Guard Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
