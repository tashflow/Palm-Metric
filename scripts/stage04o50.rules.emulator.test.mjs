import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const EXPECTED_RULES_FILE = 'firestore.unified.candidate.rules';
const EXPECTED_RULES_SHA256 = '85b3c96df94512b2cc273c3e79290d75e1f86d40b48679f21fea9d779f0eec90';
const EXPECTED_RULES_BYTES = 57824;
const EMULATOR_HOST = '127.0.0.1';
const EMULATOR_PORT = 8089;
const DISPOSABLE_PROJECT_ID = process.env.QA_PROJECT_ID || 'demo-palm-metric-qa';
const REPORT_PATH = process.env.QA_REPORT_PATH || 'qa-artifacts/emulator-qa-report.json';

const ALLOWLISTED_UID_1 = '39H76y4E55g5yX2uY0lE5bQ3a393';
const ALLOWLISTED_EMAIL_1 = 'palmmetric1@gmail.com';
const VERIFIED_ISO = '2026-12-22T12:00:00.000Z';

function loadTestingDeps() {
  const toolsDir = process.env.QA_TOOLS_DIR;
  if (toolsDir) {
    const req = createRequire(path.join(path.resolve(toolsDir), 'package.json'));
    return {
      rut: req('@firebase/rules-unit-testing'),
      fsMod: req('firebase/firestore'),
    };
  }
  const req = createRequire(import.meta.url);
  return {
    rut: req('@firebase/rules-unit-testing'),
    fsMod: req('firebase/firestore'),
  };
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeOrderRequestCreateData(requestId, customerUid, serverTimestamp, overrides = {}) {
  return {
    requestId,
    requestReference: `REQ-${requestId.slice(-8).toUpperCase().replace(/[^A-Z0-9_-]/g, 'X')}`,
    customerUid,
    customerName: 'QA Customer',
    customerContact: '+966500001111',
    orderType: 'pickup',
    currency: 'SAR',
    status: 'pending_review',
    reviewStatus: 'unreviewed',
    requestSource: 'customer-app-spark',
    items: [
      {
        itemId: 'item_qa_01',
        name: 'V60 Ethiopia',
        quantity: 2,
      },
    ],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    ...overrides,
  };
}

function makeVerifiedItems(itemId = 'item_qa_01', qty = 2) {
  return [
    {
      itemId,
      name: 'V60 Ethiopia',
      price: 20,
      basePrice: 20,
      customizationTotal: 0,
      lineTotal: 20 * qty,
      quantity: qty,
      inStockVerified: true,
      selectedCustomizations: [],
      specialInstructions: '',
      imageUrl: 'https://example.com/v60.jpg',
    },
  ];
}

function makeVerifiedPricing(totalSar = 40) {
  const totalHalalas = Math.round(totalSar * 100);
  return {
    currency: 'SAR',
    orderType: 'pickup',
    pricingVersion: 1,
    subtotalHalalas: totalHalalas,
    discountHalalas: 0,
    taxHalalas: 0,
    totalHalalas,
    subtotalSar: totalSar,
    discountSar: 0,
    taxSar: 0,
    totalSar,
    totalBillSar: totalSar,
    clientPriceMismatch: false,
    verifiedAtIso: VERIFIED_ISO,
  };
}

function makeOrderLineItems(itemId = 'item_qa_01', qty = 2) {
  return [
    {
      itemId,
      name: 'V60 Ethiopia',
      price: 20,
      basePrice: 20,
      customizationTotal: 0,
      quantity: qty,
      selectedCustomizations: [],
      specialInstructions: '',
      imageUrl: 'https://example.com/v60.jpg',
    },
  ];
}

function makePromotedOrderData({
  requestId,
  orderNumber,
  customerUid,
  adminUid,
  serverTimestamp,
  itemId = 'item_qa_01',
  qty = 2,
  totalSar = 40,
}) {
  return {
    orderNumber,
    customerUid,
    customerName: 'QA Customer',
    customerContact: '+966500001111',
    items: makeOrderLineItems(itemId, qty),
    subtotal: totalSar,
    discountTotal: 0,
    taxTotal: 0,
    totalBill: totalSar,
    currency: 'SAR',
    orderType: 'pickup',
    paymentMethod: 'pay_on_pickup',
    paymentStatus: 'unpaid',
    status: 'Pending',
    sourceRequestId: requestId,
    requestId,
    approvedBy: adminUid,
    approvedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function makeReconciliationData({
  orderId,
  orderNumber,
  sourceRequestId,
  status,
  adminUid,
  serverTimestamp,
  restored = true,
  resolutionState = 'restored',
  previousStock = 8,
  restoredStock = 10,
}) {
  return {
    orderId,
    orderNumber,
    sourceRequestId,
    status,
    items: [
      {
        itemId: 'item_qa_01',
        requestedQuantity: 2,
        restored,
        resolutionState,
        ...(restored ? { previousStock, restoredStock } : {}),
      },
    ],
    createdBy: adminUid,
    updatedBy: adminUid,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

async function run() {
  const startedAt = new Date().toISOString();
  const report = {
    stage: '04O.50/04O.51',
    startedAt,
    finishedAt: null,
    projectId: DISPOSABLE_PROJECT_ID,
    emulatorHost: `${EMULATOR_HOST}:${EMULATOR_PORT}`,
    rulesFile: EXPECTED_RULES_FILE,
    rulesSha256: null,
    rulesBytes: null,
    baselineVerified: false,
    summary: {
      total: 0,
      passed: 0,
      failed: 0,
      blocked: 0,
      evaluationErrors: 0,
    },
    evaluationErrors: [],
    tests: [],
    fatalError: null,
  };

  let testEnv = null;

  const rulesPath = path.resolve(process.cwd(), EXPECTED_RULES_FILE);
  try {
    if (!fs.existsSync(rulesPath)) {
      throw new Error(`Missing rules file: ${rulesPath}`);
    }
    const rulesBuf = fs.readFileSync(rulesPath);
    const rulesSha = sha256Buffer(rulesBuf);
    report.rulesSha256 = rulesSha;
    report.rulesBytes = rulesBuf.byteLength;

    if (rulesSha !== EXPECTED_RULES_SHA256 || rulesBuf.byteLength !== EXPECTED_RULES_BYTES) {
      throw new Error(
        `Candidate Rules baseline mismatch: sha=${rulesSha} (expected ${EXPECTED_RULES_SHA256}), bytes=${rulesBuf.byteLength} (expected ${EXPECTED_RULES_BYTES})`,
      );
    }
    report.baselineVerified = true;

    const { rut, fsMod } = loadTestingDeps();
    const { initializeTestEnvironment, assertSucceeds, assertFails: rawAssertFails } = rut;
    // A normal PERMISSION_DENIED trace includes the phrase "evaluation error at L..."
    // even when a rule simply evaluates false. Only flag explicit null/limit failures.
    const EVAL_ERROR_RE =
      /(null value error|maximum.{0,40}expression|expression.{0,25}limit|evaluation.{0,25}limit|exceeded.{0,40}1,?000)/i;
    let currentTestId = null;

    async function assertFails(promise, label = null) {
      let resolved = false;
      let resolvedValue;
      try {
        resolvedValue = await promise;
        resolved = true;
      } catch (err) {
        const msg = err && err.message ? String(err.message) : String(err);
        const code = err && err.code ? String(err.code) : '';
        if (EVAL_ERROR_RE.test(msg)) {
          const rec = {
            testId: currentTestId,
            label,
            code: code || null,
            message: msg,
          };
          report.evaluationErrors.push(rec);
          console.log(
            `[EVAL-ERROR] ${currentTestId || 'unknown'}${label ? ` (${label})` : ''}: ${code || 'error'} — ${msg}`,
          );
          throw new Error(
            `Non-clean DENY (${label || currentTestId || 'assertFails'}): rule evaluation error masked denial: ${msg}`,
          );
        }
        return rawAssertFails(Promise.reject(err));
      }
      if (resolved) {
        return rawAssertFails(Promise.resolve(resolvedValue));
      }
    }
    const {
      collection,
      deleteDoc,
      doc,
      getDoc,
      getDocs,
      query,
      serverTimestamp,
      setDoc,
      Timestamp,
      updateDoc,
      where,
      writeBatch,
    } = fsMod;

    testEnv = await initializeTestEnvironment({
      projectId: DISPOSABLE_PROJECT_ID,
      firestore: {
        host: EMULATOR_HOST,
        port: EMULATOR_PORT,
        rules: rulesBuf.toString('utf8'),
      },
    });

    async function seedDoc(docPath, data) {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        const db = ctx.firestore();
        await setDoc(doc(db, docPath), data);
      });
    }

    async function runCase(meta, fn) {
      const entry = {
        id: meta.id,
        category: meta.category,
        authState: meta.authState,
        tokenClaims: meta.tokenClaims ?? null,
        operation: meta.operation,
        targetPath: meta.targetPath,
        expected: meta.expected,
        actual: null,
        status: 'FAIL',
        rulesCondition: meta.rulesCondition,
        note: null,
      };
      currentTestId = meta.id;
      try {
        const res = await fn();
        if (res && res.blocked) {
          entry.status = 'BLOCKED';
          entry.actual = res.reason || 'BLOCKED';
          entry.note = res.note ?? null;
        } else {
          entry.status = 'PASS';
          entry.actual = (res && res.actual) || meta.expected;
          if (res && res.note) entry.note = res.note;
        }
      } catch (err) {
        entry.status = 'FAIL';
        entry.actual = `ERROR: ${err && err.message ? err.message : String(err)}`;
      } finally {
        currentTestId = null;
      }
      report.tests.push(entry);
      const tag = entry.status === 'PASS' ? 'PASS' : entry.status === 'BLOCKED' ? 'BLOCKED' : 'FAIL';
      console.log(`[${tag}] ${entry.id}: ${entry.operation} ${entry.targetPath} -> expected=${entry.expected} actual=${entry.actual}`);
    }

    const baseTs = Timestamp.fromDate(new Date('2026-12-22T10:00:00.000Z'));

    // Common public/private fixtures (unique IDs used where mutation tests occur)
    await seedDoc('menu/item_pub_01', {
      name: 'Pub Item',
      category: 'coffee',
      price: 20,
      description: 'Public in-stock item',
      inStock: true,
      stockQuantity: 10,
      stockCount: 10,
      imageUrl: 'https://example.com/pub.jpg',
      storagePath: 'menu/pub.jpg',
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('menu/item_priv_01', {
      name: 'Out Item',
      category: 'coffee',
      price: 20,
      description: 'Out-of-stock item',
      inStock: false,
      stockQuantity: 0,
      stockCount: 0,
      imageUrl: 'https://example.com/out.jpg',
      storagePath: 'menu/out.jpg',
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('categories/cat_pub_01', {
      key: 'coffee',
      nameEn: 'Coffee',
      nameAr: 'قهوة',
      sortOrder: 1,
      isActive: true,
      allowMilkOption: true,
      allowTemperature: true,
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('categories/cat_priv_01', {
      key: 'hidden',
      nameEn: 'Hidden',
      nameAr: 'مخفي',
      sortOrder: 2,
      isActive: false,
      allowMilkOption: false,
      allowTemperature: false,
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('billboards/bb_pub_01', {
      title: 'Public Banner',
      mediaType: 'image',
      mediaUrl: 'https://example.com/bb.jpg',
      storagePath: 'billboards/bb.jpg',
      isActive: true,
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('productCustomizations/item_pub_01', {
      productId: 'item_pub_01',
      enabled: true,
      schemaVersion: 1,
      allowSpecialInstructions: true,
      updatedBy: ALLOWLISTED_UID_1,
      updatedAt: baseTs,
      groups: [],
    });
    await seedDoc('mediaAssets/asset_pub_01', {
      mimeType: 'image/jpeg',
      totalBytes: 1024,
      chunkCount: 1,
      isPublic: true,
      createdBy: ALLOWLISTED_UID_1,
      createdAt: baseTs,
    });
    await seedDoc('mediaAssets/asset_pub_01/chunks/c0', {
      index: 0,
      data: 'aGVsbG8=',
      createdAt: baseTs,
    });
    await seedDoc('mediaAssets/asset_priv_01', {
      mimeType: 'image/jpeg',
      totalBytes: 1024,
      chunkCount: 0,
      isPublic: false,
      createdBy: ALLOWLISTED_UID_1,
      createdAt: baseTs,
    });
    await seedDoc('reports/rep_qa_01', { summary: 'admin only' });
    await seedDoc('orderNumbers/PM-900001', {
      orderNumber: 'PM-900001',
      orderId: 'ord_req_seed_01',
      requestId: 'req_seed_01',
      customerUid: 'cust_a',
      createdAt: baseTs,
    });
    await seedDoc('orderRequests/req_seed_a', {
      requestId: 'req_seed_a',
      requestReference: 'REQ-SEEDA01',
      customerUid: 'cust_a',
      customerName: 'Cust A',
      customerContact: '+966500000001',
      orderType: 'pickup',
      currency: 'SAR',
      status: 'pending_review',
      reviewStatus: 'unreviewed',
      requestSource: 'customer-app-spark',
      items: [{ itemId: 'item_pub_01', quantity: 1 }],
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('orderRequests/req_seed_b', {
      requestId: 'req_seed_b',
      requestReference: 'REQ-SEEDB01',
      customerUid: 'cust_b',
      customerName: 'Cust B',
      customerContact: '+966500000002',
      orderType: 'pickup',
      currency: 'SAR',
      status: 'pending_review',
      reviewStatus: 'unreviewed',
      requestSource: 'customer-app-spark',
      items: [{ itemId: 'item_pub_01', quantity: 1 }],
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('orders/ord_req_seed_a', {
      orderNumber: 'PM-900002',
      customerUid: 'cust_a',
      customerName: 'Cust A',
      customerContact: '+966500000001',
      items: makeOrderLineItems('item_pub_01', 1),
      totalBill: 20,
      status: 'Pending',
      sourceRequestId: 'req_seed_a',
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('orders/ord_req_seed_b', {
      orderNumber: 'PM-900003',
      customerUid: 'cust_b',
      customerName: 'Cust B',
      customerContact: '+966500000002',
      items: makeOrderLineItems('item_pub_01', 1),
      totalBill: 20,
      status: 'Pending',
      sourceRequestId: 'req_seed_b',
      createdAt: baseTs,
      updatedAt: baseTs,
    });
    await seedDoc('fcmTokens/cust_a_tokentest12345', {
      uid: 'cust_a',
      token: 'tokentest1234567890',
      updatedAt: VERIFIED_ISO,
      userAgent: 'qa-runner',
    });
    await seedDoc('admins/dir_disabled_01', {
      email: 'disabled-dir@example.com',
      displayName: 'Disabled Dir',
      enabled: false,
      isAdmin: true,
      createdAt: baseTs,
    });
    await seedDoc('admins/dir_notadmin_01', {
      email: 'notadmin-dir@example.com',
      displayName: 'NotAdmin Dir',
      enabled: true,
      isAdmin: false,
      createdAt: baseTs,
    });
    await seedDoc('admins/dir_enabled_01', {
      email: 'enabled-dir@example.com',
      displayName: 'Enabled Dir',
      enabled: true,
      isAdmin: true,
      createdAt: baseTs,
    });
    await seedDoc('admins/dir_malformed_01', {
      email: 'malformed-dir@example.com',
      displayName: 'Malformed Dir',
      enabled: 'true',
      isAdmin: 1,
      createdAt: baseTs,
    });
    await seedDoc('orderRequestAuditLogs/audit_seed_01', {
      requestId: 'req_seed_a',
      action: 'start_review',
      adminUid: ALLOWLISTED_UID_1,
      createdAt: baseTs,
    });
    await seedDoc('inventoryReconciliations/ord_recon_seed_01', {
      orderId: 'ord_recon_seed_01',
      orderNumber: 'PM-900099',
      sourceRequestId: 'req_recon_seed_01',
      status: 'reconciliation_completed',
      items: [
        {
          itemId: 'item_pub_01',
          requestedQuantity: 1,
          restored: true,
          resolutionState: 'restored',
          previousStock: 9,
          restoredStock: 10,
        },
      ],
      createdBy: ALLOWLISTED_UID_1,
      updatedBy: ALLOWLISTED_UID_1,
      createdAt: baseTs,
      updatedAt: baseTs,
    });

    // Context helpers
    const unauth = () => testEnv.unauthenticatedContext().firestore();
    const authCtx = (uid, claims = {}) => testEnv.authenticatedContext(uid, claims).firestore();
    const adminTokenClaims = {
      email: ALLOWLISTED_EMAIL_1,
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    };
    const custAClaims = {
      email: 'cust-a@example.com',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    };
    const custBClaims = {
      email: 'cust-b@example.com',
      email_verified: true,
      firebase: { sign_in_provider: 'google.com' },
    };

    // ==================== AUTH-01 .. AUTH-08 ====================
    await runCase(
      {
        id: 'AUTH-01',
        category: 'Authentication',
        authState: 'unauthenticated',
        operation: 'GET+LIST public collections (filtered)',
        targetPath: '/menu, /categories, /billboards, /productCustomizations, /mediaAssets, /mediaAssets/asset_pub_01/chunks/c0',
        expected: 'ALLOW',
        rulesCondition: 'isAdmin() returns false cleanly + public flag true',
      },
      async () => {
        const db = unauth();
        await assertSucceeds(getDoc(doc(db, 'menu/item_pub_01')));
        await assertSucceeds(getDocs(query(collection(db, 'menu'), where('inStock', '==', true))));
        await assertSucceeds(getDoc(doc(db, 'categories/cat_pub_01')));
        await assertSucceeds(getDocs(query(collection(db, 'categories'), where('isActive', '==', true))));
        await assertSucceeds(getDoc(doc(db, 'billboards/bb_pub_01')));
        await assertSucceeds(getDocs(query(collection(db, 'billboards'), where('isActive', '==', true))));
        await assertSucceeds(getDoc(doc(db, 'productCustomizations/item_pub_01')));
        await assertSucceeds(getDocs(query(collection(db, 'productCustomizations'), where('enabled', '==', true))));
        await assertSucceeds(getDoc(doc(db, 'mediaAssets/asset_pub_01')));
        await assertSucceeds(getDocs(query(collection(db, 'mediaAssets'), where('isPublic', '==', true))));
        await assertSucceeds(getDoc(doc(db, 'mediaAssets/asset_pub_01/chunks/c0')));
        return { actual: 'ALLOW (all 11 public reads/queries succeeded)' };
      },
    );

    await runCase(
      {
        id: 'AUTH-02',
        category: 'Authentication',
        authState: 'unauthenticated',
        operation: 'GET+LIST+WRITE private/admin/default-deny',
        targetPath: '/menu/item_priv_01, /categories/cat_priv_01, /mediaAssets/asset_priv_01, /orderRequests, /orders, /admins, /reports, /menu/x',
        expected: 'DENY',
        rulesCondition: 'isSignedIn(), isAdmin(), global default-deny',
      },
      async () => {
        const db = unauth();
        await assertFails(getDoc(doc(db, 'menu/item_priv_01')));
        await assertFails(getDoc(doc(db, 'categories/cat_priv_01')));
        await assertFails(getDoc(doc(db, 'mediaAssets/asset_priv_01')));
        await assertFails(getDoc(doc(db, 'orderRequests/req_seed_a')));
        await assertFails(getDoc(doc(db, 'orders/ord_req_seed_a')));
        await assertFails(getDocs(collection(db, 'admins')));
        await assertFails(getDoc(doc(db, 'reports/rep_qa_01')));
        await assertFails(setDoc(doc(db, 'menu/item_unauth_write'), { name: 'bad' }));
        return { actual: 'DENY (all 8 unauthenticated private/write ops denied)' };
      },
    );

    await runCase(
      {
        id: 'AUTH-03',
        category: 'Authentication',
        authState: 'authenticated non-admin (verified, no /admins doc)',
        tokenClaims: custAClaims,
        operation: 'GET+LIST own resources & own /admins/{uid}',
        targetPath: '/orderRequests, /orders, /fcmTokens, /admins/cust_a',
        expected: 'ALLOW',
        rulesCondition: 'isSignedIn() + owner check + isDirectoryAdmin() exists() guard',
      },
      async () => {
        const db = authCtx('cust_a', custAClaims);
        await assertSucceeds(getDoc(doc(db, 'orderRequests/req_seed_a')));
        await assertSucceeds(getDocs(query(collection(db, 'orderRequests'), where('customerUid', '==', 'cust_a'))));
        await assertSucceeds(getDoc(doc(db, 'orders/ord_req_seed_a')));
        await assertSucceeds(getDocs(query(collection(db, 'orders'), where('customerUid', '==', 'cust_a'))));
        await assertSucceeds(getDoc(doc(db, 'fcmTokens/cust_a_tokentest12345')));
        await assertSucceeds(getDocs(query(collection(db, 'fcmTokens'), where('uid', '==', 'cust_a'))));
        await assertSucceeds(getDoc(doc(db, 'admins/cust_a')));
        return { actual: 'ALLOW (all 7 owner-scoped ops succeeded)' };
      },
    );

    await runCase(
      {
        id: 'AUTH-04',
        category: 'Authentication',
        authState: 'anonymous',
        tokenClaims: { firebase: { sign_in_provider: 'anonymous' } },
        operation: 'CREATE+GET own orderRequest; DENY admin list',
        targetPath: '/orderRequests/req_anon_01, /orders',
        expected: 'ALLOW own create/get; DENY admin list',
        rulesCondition: 'isSignedIn() vs isNonAnonymousUser()',
      },
      async () => {
        const db = authCtx('anon_qa_01', { firebase: { sign_in_provider: 'anonymous' } });
        await assertSucceeds(
          setDoc(doc(db, 'orderRequests/req_anon_01'), makeOrderRequestCreateData('req_anon_01', 'anon_qa_01', serverTimestamp)),
        );
        await assertSucceeds(getDoc(doc(db, 'orderRequests/req_anon_01')));
        await assertFails(getDocs(collection(db, 'orders')));
        return { actual: 'ALLOW own create/get; DENY admin list' };
      },
    );

    await runCase(
      {
        id: 'AUTH-05',
        category: 'Authentication',
        authState: 'verified allowlisted token omitting firebase claim',
        tokenClaims: { email: ALLOWLISTED_EMAIL_1, email_verified: true },
        operation: 'LIST /orders',
        targetPath: '/orders',
        expected: 'ALLOW',
        rulesCondition: "isNonAnonymousUser() !('firebase' in request.auth.token)",
      },
      async () => {
        const db = authCtx('missing_fb_claim_uid', {
          email: ALLOWLISTED_EMAIL_1,
          email_verified: true,
        });
        await assertSucceeds(getDocs(collection(db, 'orders')));
        return {
          actual: 'ALLOW',
          note: 'Note: @firebase/rules-unit-testing may inject default firebase claim when omitted.',
        };
      },
    );

    await runCase(
      {
        id: 'AUTH-06',
        category: 'Authentication',
        authState: 'verified allowlisted email with malformed non-map firebase claim',
        tokenClaims: { email: ALLOWLISTED_EMAIL_1, email_verified: true, firebase: 'malformed_string' },
        operation: 'LIST /orders (DENY); GET /menu/item_pub_01 (ALLOW)',
        targetPath: '/orders, /menu/item_pub_01',
        expected: 'DENY admin; ALLOW public',
        rulesCondition: 'isNonAnonymousUser() request.auth.token.firebase is map',
      },
      async () => {
        const db = authCtx('bad_fb_claim_uid', {
          email: ALLOWLISTED_EMAIL_1,
          email_verified: true,
          firebase: 'malformed_string',
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertSucceeds(getDoc(doc(db, 'menu/item_pub_01')));
        return { actual: 'DENY admin; ALLOW public' };
      },
    );

    await runCase(
      {
        id: 'AUTH-07',
        category: 'Authentication',
        authState: 'verified allowlisted email with firebase map missing sign_in_provider',
        tokenClaims: { email: ALLOWLISTED_EMAIL_1, email_verified: true, firebase: {} },
        operation: 'LIST /orders',
        targetPath: '/orders',
        expected: 'ALLOW',
        rulesCondition: "isNonAnonymousUser() !('sign_in_provider' in request.auth.token.firebase)",
      },
      async () => {
        const db = authCtx('no_provider_uid', {
          email: ALLOWLISTED_EMAIL_1,
          email_verified: true,
          firebase: {},
        });
        await assertSucceeds(getDocs(collection(db, 'orders')));
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'AUTH-08',
        category: 'Authentication',
        authState: 'anonymous provider with allowlisted UID + verified email',
        tokenClaims: { email: ALLOWLISTED_EMAIL_1, email_verified: true, firebase: { sign_in_provider: 'anonymous' } },
        operation: 'GET+LIST /orders, /admins',
        targetPath: '/orders, /admins',
        expected: 'DENY',
        rulesCondition: "isNonAnonymousUser() sign_in_provider != 'anonymous'",
      },
      async () => {
        const db = authCtx(ALLOWLISTED_UID_1, {
          email: ALLOWLISTED_EMAIL_1,
          email_verified: true,
          firebase: { sign_in_provider: 'anonymous' },
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertFails(getDocs(collection(db, 'admins')));
        return { actual: 'DENY' };
      },
    );

    // ==================== ADM-01 .. ADM-10 ====================
    await runCase(
      {
        id: 'ADM-01',
        category: 'Admin Identity',
        authState: 'verified allowlisted email (no /admins doc)',
        tokenClaims: adminTokenClaims,
        operation: 'GET+LIST /orders, /orderRequests, /admins',
        targetPath: '/orders, /orderRequests, /admins',
        expected: 'ALLOW',
        rulesCondition: 'isVerifiedAdminToken() email allowlist',
      },
      async () => {
        const db = authCtx('allowlisted_email_only_uid', adminTokenClaims);
        await assertSucceeds(getDocs(collection(db, 'orders')));
        await assertSucceeds(getDocs(collection(db, 'orderRequests')));
        await assertSucceeds(getDocs(collection(db, 'admins')));
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'ADM-02',
        category: 'Admin Identity',
        authState: 'unverified allowlisted email',
        tokenClaims: { email: ALLOWLISTED_EMAIL_1, email_verified: false, firebase: { sign_in_provider: 'google.com' } },
        operation: 'LIST /orders, /admins',
        targetPath: '/orders, /admins',
        expected: 'DENY',
        rulesCondition: 'isEmailVerifiedToken() email_verified == true',
      },
      async () => {
        const db = authCtx('unverified_allow_uid', {
          email: ALLOWLISTED_EMAIL_1,
          email_verified: false,
          firebase: { sign_in_provider: 'google.com' },
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertFails(getDocs(collection(db, 'admins')));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'ADM-03',
        category: 'Admin Identity',
        authState: 'verified non-allowlisted email (no /admins doc)',
        tokenClaims: custAClaims,
        operation: 'LIST /orders, /orderRequests, /admins',
        targetPath: '/orders, /orderRequests, /admins',
        expected: 'DENY',
        rulesCondition: 'isVerifiedAdminToken() false + isDirectoryAdmin() exists() false',
      },
      async () => {
        const db = authCtx('non_allowlisted_uid', custAClaims);
        await assertFails(getDocs(collection(db, 'orders')));
        await assertFails(getDocs(collection(db, 'orderRequests')));
        await assertFails(getDocs(collection(db, 'admins')));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'ADM-04',
        category: 'Admin Identity',
        authState: 'verified token missing email claim (non-allowlisted UID)',
        tokenClaims: { email_verified: true, firebase: { sign_in_provider: 'google.com' } },
        operation: 'LIST /orders, /admins',
        targetPath: '/orders, /admins',
        expected: 'DENY',
        rulesCondition: "isVerifiedAdminToken() 'email' in request.auth.token",
      },
      async () => {
        const db = authCtx('no_email_uid', {
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertFails(getDocs(collection(db, 'admins')));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'ADM-05',
        category: 'Admin Identity',
        authState: 'verified token non-string email claim (123)',
        tokenClaims: { email: 123, email_verified: true, firebase: { sign_in_provider: 'google.com' } },
        operation: 'DENY /orders list; ALLOW /menu/item_pub_01 get',
        targetPath: '/orders, /menu/item_pub_01',
        expected: 'DENY admin; ALLOW public',
        rulesCondition: 'isVerifiedAdminToken() request.auth.token.email is string',
      },
      async () => {
        const db = authCtx('num_email_uid', {
          email: 123,
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertSucceeds(getDoc(doc(db, 'menu/item_pub_01')));
        return { actual: 'DENY admin; ALLOW public' };
      },
    );

    await runCase(
      {
        id: 'ADM-06',
        category: 'Admin Identity',
        authState: 'verified non-allowlisted user, /admins/{uid} absent',
        tokenClaims: { email: 'nodoc@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } },
        operation: 'DENY admin list /orders; ALLOW own get /orderRequests/req_nodoc_01',
        targetPath: '/orders, /orderRequests/req_nodoc_01',
        expected: 'DENY admin; ALLOW own',
        rulesCondition: 'isDirectoryAdmin() exists(/databases/$(database)/documents/admins/$(uid))',
      },
      async () => {
        await seedDoc('orderRequests/req_nodoc_01', {
          requestId: 'req_nodoc_01',
          requestReference: 'REQ-NODOC01',
          customerUid: 'nodoc_uid_01',
          customerName: 'No Doc',
          customerContact: '+966500000099',
          orderType: 'pickup',
          currency: 'SAR',
          status: 'pending_review',
          requestSource: 'customer-app-spark',
          items: [{ itemId: 'item_pub_01', quantity: 1 }],
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        const db = authCtx('nodoc_uid_01', {
          email: 'nodoc@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertSucceeds(getDoc(doc(db, 'orderRequests/req_nodoc_01')));
        return { actual: 'DENY admin; ALLOW own' };
      },
    );

    await runCase(
      {
        id: 'ADM-07',
        category: 'Admin Identity',
        authState: 'directory admin enabled=false, isAdmin=true',
        tokenClaims: { email: 'disabled-dir@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } },
        operation: 'LIST /orders, /admins',
        targetPath: '/orders, /admins',
        expected: 'DENY',
        rulesCondition: "isDirectoryAdminDoc() d.get('enabled', false) == true",
      },
      async () => {
        const db = authCtx('dir_disabled_01', {
          email: 'disabled-dir@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertFails(getDocs(collection(db, 'admins')));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'ADM-08',
        category: 'Admin Identity',
        authState: 'directory admin enabled=true, isAdmin=false',
        tokenClaims: { email: 'notadmin-dir@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } },
        operation: 'LIST /orders, /admins',
        targetPath: '/orders, /admins',
        expected: 'DENY',
        rulesCondition: "isDirectoryAdminDoc() d.get('isAdmin', false) == true",
      },
      async () => {
        const db = authCtx('dir_notadmin_01', {
          email: 'notadmin-dir@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertFails(getDocs(collection(db, 'admins')));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'ADM-09',
        category: 'Admin Identity',
        authState: 'directory admin enabled=true, isAdmin=true (verified)',
        tokenClaims: { email: 'enabled-dir@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } },
        operation: 'LIST /orders, /orderRequests, /admins, /reports',
        targetPath: '/orders, /orderRequests, /admins, /reports',
        expected: 'ALLOW',
        rulesCondition: 'isDirectoryAdmin() exists() + enabled==true && isAdmin==true',
      },
      async () => {
        const db = authCtx('dir_enabled_01', {
          email: 'enabled-dir@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        await assertSucceeds(getDocs(collection(db, 'orders')));
        await assertSucceeds(getDocs(collection(db, 'orderRequests')));
        await assertSucceeds(getDocs(collection(db, 'admins')));
        await assertSucceeds(getDocs(collection(db, 'reports')));
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'ADM-10',
        category: 'Admin Identity',
        authState: "directory admin malformed fields (enabled='true', isAdmin=1)",
        tokenClaims: { email: 'malformed-dir@example.com', email_verified: true, firebase: { sign_in_provider: 'google.com' } },
        operation: 'LIST /orders, /admins',
        targetPath: '/orders, /admins',
        expected: 'DENY',
        rulesCondition: 'isDirectoryAdminDoc() strict boolean true equality',
      },
      async () => {
        const db = authCtx('dir_malformed_01', {
          email: 'malformed-dir@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        await assertFails(getDocs(collection(db, 'orders')));
        await assertFails(getDocs(collection(db, 'admins')));
        return { actual: 'DENY' };
      },
    );

    // ==================== BND-01 .. BND-06 ====================
    await runCase(
      {
        id: 'BND-01',
        category: 'Authorization Boundaries',
        authState: 'authenticated non-admin',
        tokenClaims: custAClaims,
        operation: 'CREATE+UPDATE+DELETE own /admins/cust_a',
        targetPath: '/admins/cust_a',
        expected: 'DENY',
        rulesCondition: '/admins/{adminUid} allow create, update, delete: if false',
      },
      async () => {
        const db = authCtx('cust_a', custAClaims);
        await assertFails(
          setDoc(doc(db, 'admins/cust_a'), {
            email: 'cust-a@example.com',
            displayName: 'Cust A',
            enabled: true,
            isAdmin: true,
            createdAt: serverTimestamp(),
          }),
        );
        await assertFails(updateDoc(doc(db, 'admins/dir_disabled_01'), { enabled: true }));
        await assertFails(deleteDoc(doc(db, 'admins/dir_enabled_01')));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'BND-02',
        category: 'Authorization Boundaries',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'CREATE+UPDATE+DELETE /admins',
        targetPath: '/admins/new_adm_01, /admins/dir_enabled_01',
        expected: 'DENY',
        rulesCondition: '/admins/{adminUid} allow create, update, delete: if false',
      },
      async () => {
        const db = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        await assertFails(
          setDoc(doc(db, 'admins/new_adm_01'), {
            email: 'new@example.com',
            displayName: 'New',
            enabled: true,
            isAdmin: true,
            createdAt: serverTimestamp(),
          }),
        );
        await assertFails(updateDoc(doc(db, 'admins/dir_enabled_01'), { enabled: false }));
        await assertFails(deleteDoc(doc(db, 'admins/dir_enabled_01')));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'BND-03',
        category: 'Authorization Boundaries',
        authState: 'allowlisted admin & non-admin',
        tokenClaims: adminTokenClaims,
        operation: 'GET+WRITE /users/{uid} and /idempotencyKeys/{k}',
        targetPath: '/users/cust_a, /idempotencyKeys/k1',
        expected: 'DENY',
        rulesCondition: 'global default-deny + /idempotencyKeys read/write false',
      },
      async () => {
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        const cust = authCtx('cust_a', custAClaims);
        await assertFails(getDoc(doc(adm, 'users/cust_a')));
        await assertFails(setDoc(doc(cust, 'users/cust_a'), { role: 'admin' }));
        await assertFails(getDoc(doc(adm, 'idempotencyKeys/k1')));
        await assertFails(setDoc(doc(adm, 'idempotencyKeys/k1'), { used: true }));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'BND-04',
        category: 'Authorization Boundaries',
        authState: 'Customer A (verified non-admin)',
        tokenClaims: custAClaims,
        operation: 'GET+LIST Customer B docs',
        targetPath: '/orderRequests/req_seed_b, /orders/ord_req_seed_b',
        expected: 'DENY',
        rulesCondition: 'customerUid == request.auth.uid',
      },
      async () => {
        const db = authCtx('cust_a', custAClaims);
        await assertFails(getDoc(doc(db, 'orderRequests/req_seed_b')));
        await assertFails(getDocs(query(collection(db, 'orderRequests'), where('customerUid', '==', 'cust_b'))));
        await assertFails(getDoc(doc(db, 'orders/ord_req_seed_b')));
        await assertFails(getDocs(query(collection(db, 'orders'), where('customerUid', '==', 'cust_b'))));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'BND-05',
        category: 'Authorization Boundaries',
        authState: 'unauthenticated & non-admin',
        operation: 'Unfiltered LIST on public collections',
        targetPath: '/menu, /categories, /billboards, /productCustomizations, /mediaAssets',
        expected: 'DENY',
        rulesCondition: 'query constraint must prove Rules filter predicate',
      },
      async () => {
        const db = unauth();
        await assertFails(getDocs(collection(db, 'menu')));
        await assertFails(getDocs(collection(db, 'categories')));
        await assertFails(getDocs(collection(db, 'billboards')));
        await assertFails(getDocs(collection(db, 'productCustomizations')));
        await assertFails(getDocs(collection(db, 'mediaAssets')));
        return { actual: 'DENY (all 5 unfiltered public list queries denied)' };
      },
    );

    await runCase(
      {
        id: 'BND-06',
        category: 'Authorization Boundaries',
        authState: 'token admin & enabled dir admin vs non-admin, unauth, invalid dir admins, invalid doc ID',
        operation: 'LIST admin-only collections + invalid ID GET /inventoryReconciliations',
        targetPath: '/orderRequests, /orders, /admins, /orderNumbers, /reports, /orderRequestAuditLogs, /inventoryReconciliations',
        expected: 'ALLOW token admin & enabled directory admin; DENY non-admin, unauth, invalid directory admins, and invalid ID get',
        rulesCondition: 'isAdmin() on list; isValidId(orderId) && isAdmin() on get',
      },
      async () => {
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        const dirEnabled = authCtx('dir_enabled_01', {
          email: 'enabled-dir@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        const cust = authCtx('cust_a', custAClaims);
        const anon = unauth();
        const dirDisabled = authCtx('dir_disabled_01', {
          email: 'disabled-dir@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        const dirNotAdmin = authCtx('dir_notadmin_01', {
          email: 'notadmin-dir@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        const dirMalformed = authCtx('dir_malformed_01', {
          email: 'malformed-dir@example.com',
          email_verified: true,
          firebase: { sign_in_provider: 'google.com' },
        });
        const cols = [
          'orderRequests',
          'orders',
          'admins',
          'orderNumbers',
          'reports',
          'orderRequestAuditLogs',
          'inventoryReconciliations',
        ];
        for (const c of cols) {
          await assertSucceeds(getDocs(collection(adm, c)));
          await assertSucceeds(getDocs(collection(dirEnabled, c)));
          await assertFails(getDocs(collection(cust, c)), `cust_a LIST /${c}`);
          await assertFails(getDocs(collection(anon, c)), `unauth LIST /${c}`);
        }
        for (const [label, ctx] of [
          ['dir_disabled_01', dirDisabled],
          ['dir_notadmin_01', dirNotAdmin],
          ['dir_malformed_01', dirMalformed],
        ]) {
          await assertFails(
            getDocs(collection(ctx, 'inventoryReconciliations')),
            `${label} LIST /inventoryReconciliations`,
          );
        }
        await assertFails(
          getDoc(doc(adm, 'inventoryReconciliations', 'invalid.order.id!')),
          'token admin GET invalid ID /inventoryReconciliations/invalid.order.id!',
        );
        return {
          actual: 'ALLOW token+enabled-dir admin (7/7); DENY cust_a+unauth (7/7), invalid dir admins (3/3), invalid ID get',
        };
      },
    );

    // ==================== ORD-01 .. ORD-09 ====================
    await runCase(
      {
        id: 'ORD-01',
        category: 'Order Lifecycle',
        authState: 'Customer A',
        tokenClaims: custAClaims,
        operation: 'CREATE valid pending_review orderRequest',
        targetPath: '/orderRequests/req_ord01',
        expected: 'ALLOW',
        rulesCondition: 'isValidOrderRequestCreate()',
      },
      async () => {
        const db = authCtx('cust_a', custAClaims);
        await assertSucceeds(
          setDoc(doc(db, 'orderRequests/req_ord01'), makeOrderRequestCreateData('req_ord01', 'cust_a', serverTimestamp)),
        );
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'ORD-02',
        category: 'Order Lifecycle',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'UPDATE pending_review -> reviewing',
        targetPath: '/orderRequests/req_ord02',
        expected: 'ALLOW',
        rulesCondition: 'isAllowedRequestStatusTransition() + isValidOrderRequestAdminUpdate()',
      },
      async () => {
        await seedDoc('orderRequests/req_ord02', {
          requestId: 'req_ord02',
          requestReference: 'REQ-ORD02',
          customerUid: 'cust_a',
          customerName: 'Cust A',
          customerContact: '+966500001111',
          orderType: 'pickup',
          currency: 'SAR',
          status: 'pending_review',
          reviewStatus: 'unreviewed',
          requestSource: 'customer-app-spark',
          items: [{ itemId: 'item_pub_01', quantity: 2 }],
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        await assertSucceeds(
          updateDoc(doc(adm, 'orderRequests/req_ord02'), {
            status: 'reviewing',
            reviewStatus: 'in_review',
            reviewedBy: ALLOWLISTED_UID_1,
            reviewedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          }),
        );
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'ORD-03',
        category: 'Order Lifecycle',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'UPDATE reviewing -> verified',
        targetPath: '/orderRequests/req_ord03',
        expected: 'ALLOW',
        rulesCondition: 'isValidOrderRequestAdminUpdate() verified branch',
      },
      async () => {
        await seedDoc('orderRequests/req_ord03', {
          requestId: 'req_ord03',
          requestReference: 'REQ-ORD03',
          customerUid: 'cust_a',
          customerName: 'Cust A',
          customerContact: '+966500001111',
          orderType: 'pickup',
          currency: 'SAR',
          status: 'reviewing',
          reviewStatus: 'in_review',
          reviewedBy: ALLOWLISTED_UID_1,
          reviewedAt: baseTs,
          requestSource: 'customer-app-spark',
          items: [{ itemId: 'item_pub_01', quantity: 2 }],
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        await assertSucceeds(
          updateDoc(doc(adm, 'orderRequests/req_ord03'), {
            status: 'verified',
            reviewStatus: 'verified',
            verifiedBy: ALLOWLISTED_UID_1,
            verifiedAt: serverTimestamp(),
            verifiedItems: makeVerifiedItems('item_pub_01', 2),
            verifiedPricing: makeVerifiedPricing(40),
            verifiedTotalSar: 40,
            updatedAt: serverTimestamp(),
          }),
        );
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'ORD-04',
        category: 'Order Lifecycle',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'UPDATE verified -> rejected (with reason)',
        targetPath: '/orderRequests/req_ord04',
        expected: 'ALLOW',
        rulesCondition: 'isValidOrderRequestAdminUpdate() rejected branch',
      },
      async () => {
        await seedDoc('orderRequests/req_ord04', {
          requestId: 'req_ord04',
          requestReference: 'REQ-ORD04',
          customerUid: 'cust_a',
          customerName: 'Cust A',
          customerContact: '+966500001111',
          orderType: 'pickup',
          currency: 'SAR',
          status: 'verified',
          reviewStatus: 'verified',
          requestSource: 'customer-app-spark',
          items: [{ itemId: 'item_pub_01', quantity: 2 }],
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        await assertSucceeds(
          updateDoc(doc(adm, 'orderRequests/req_ord04'), {
            status: 'rejected',
            reviewStatus: 'rejected',
            rejectedBy: ALLOWLISTED_UID_1,
            rejectedAt: serverTimestamp(),
            rejectionReason: 'Branch closed for maintenance',
            updatedAt: serverTimestamp(),
          }),
        );
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'ORD-05',
        category: 'Order Lifecycle',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'ATOMIC BATCH promote -> order_created + /orders + /orderNumbers',
        targetPath: '/orderRequests/req_ord05 + /orders/ord_req_ord05 + /orderNumbers/PM-700005',
        expected: 'ALLOW',
        rulesCondition: 'isValidPromotedOrderCreate() + getAfter() cross-doc binding',
      },
      async () => {
        await seedDoc('orderRequests/req_ord05', {
          requestId: 'req_ord05',
          requestReference: 'REQ-ORD05',
          customerUid: 'cust_a',
          customerName: 'Cust A',
          customerContact: '+966500001111',
          orderType: 'pickup',
          currency: 'SAR',
          status: 'verified',
          reviewStatus: 'verified',
          reviewedBy: ALLOWLISTED_UID_1,
          reviewedAt: baseTs,
          verifiedBy: ALLOWLISTED_UID_1,
          verifiedAt: baseTs,
          verifiedItems: makeVerifiedItems('item_qa_01', 2),
          verifiedPricing: makeVerifiedPricing(40),
          verifiedTotalSar: 40,
          requestSource: 'customer-app-spark',
          items: [{ itemId: 'item_qa_01', quantity: 2 }],
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        const batch = writeBatch(adm);
        batch.update(doc(adm, 'orderRequests/req_ord05'), {
          status: 'order_created',
          reviewStatus: 'approved',
          approvedOrderId: 'ord_req_ord05',
          approvedOrderNumber: 'PM-700005',
          approvedBy: ALLOWLISTED_UID_1,
          approvedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(
          doc(adm, 'orders/ord_req_ord05'),
          makePromotedOrderData({
            requestId: 'req_ord05',
            orderNumber: 'PM-700005',
            customerUid: 'cust_a',
            adminUid: ALLOWLISTED_UID_1,
            serverTimestamp,
          }),
        );
        batch.set(doc(adm, 'orderNumbers/PM-700005'), {
          orderNumber: 'PM-700005',
          orderId: 'ord_req_ord05',
          requestId: 'req_ord05',
          customerUid: 'cust_a',
          createdAt: serverTimestamp(),
        });
        await assertSucceeds(batch.commit());
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'ORD-06',
        category: 'Order Lifecycle',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'UPDATE from unknown, rejected, and order_created statuses',
        targetPath: '/orderRequests/req_ord06_unk, req_ord06_rej, req_ord06_done',
        expected: 'DENY',
        rulesCondition: 'isAllowedRequestStatusTransition()',
      },
      async () => {
        const base = {
          customerUid: 'cust_a',
          customerName: 'Cust A',
          customerContact: '+966500001111',
          orderType: 'pickup',
          currency: 'SAR',
          requestSource: 'customer-app-spark',
          items: [{ itemId: 'item_qa_01', quantity: 1 }],
          createdAt: baseTs,
          updatedAt: baseTs,
        };
        await seedDoc('orderRequests/req_ord06_unk', { ...base, requestId: 'req_ord06_unk', requestReference: 'REQ-U06', status: 'bogus_status' });
        await seedDoc('orderRequests/req_ord06_rej', { ...base, requestId: 'req_ord06_rej', requestReference: 'REQ-R06', status: 'rejected' });
        await seedDoc('orderRequests/req_ord06_done', { ...base, requestId: 'req_ord06_done', requestReference: 'REQ-D06', status: 'order_created' });
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        for (const id of ['req_ord06_unk', 'req_ord06_rej', 'req_ord06_done']) {
          await assertFails(
            updateDoc(doc(adm, `orderRequests/${id}`), {
              status: 'reviewing',
              reviewStatus: 'in_review',
              reviewedBy: ALLOWLISTED_UID_1,
              reviewedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            }),
          );
        }
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'ORD-07',
        category: 'Order Lifecycle',
        authState: 'Customer A',
        tokenClaims: custAClaims,
        operation: 'CREATE /orders/ord_fake and /orderNumbers/PM-888888',
        targetPath: '/orders/ord_fake, /orderNumbers/PM-888888',
        expected: 'DENY',
        rulesCondition: 'isAdmin() required on /orders create and /orderNumbers create',
      },
      async () => {
        const cust = authCtx('cust_a', custAClaims);
        await assertFails(
          setDoc(doc(cust, 'orders/ord_fake'), {
            orderNumber: 'PM-888888',
            customerUid: 'cust_a',
            totalBill: 0,
            status: 'Pending',
          }),
        );
        await assertFails(
          setDoc(doc(cust, 'orderNumbers/PM-888888'), {
            orderNumber: 'PM-888888',
            orderId: 'ord_fake',
            requestId: 'req_fake',
            customerUid: 'cust_a',
            createdAt: serverTimestamp(),
          }),
        );
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'ORD-08',
        category: 'Order Lifecycle',
        authState: 'Customer A',
        tokenClaims: custAClaims,
        operation: 'UPDATE /menu/item_pub_01 stock/price',
        targetPath: '/menu/item_pub_01',
        expected: 'DENY',
        rulesCondition: 'isAdmin() required on /menu update',
      },
      async () => {
        const cust = authCtx('cust_a', custAClaims);
        await assertFails(updateDoc(doc(cust, 'menu/item_pub_01'), { stockQuantity: 999, updatedAt: serverTimestamp() }));
        await assertFails(updateDoc(doc(cust, 'menu/item_pub_01'), { price: 0.01, updatedAt: serverTimestamp() }));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'ORD-09',
        category: 'Order Lifecycle',
        authState: 'Customer A',
        tokenClaims: custAClaims,
        operation: 'UPDATE (cancel) and DELETE own /orderRequests/req_seed_a',
        targetPath: '/orderRequests/req_seed_a',
        expected: 'DENY',
        rulesCondition: 'update requires isAdmin(); delete: if false',
      },
      async () => {
        const cust = authCtx('cust_a', custAClaims);
        await assertFails(
          updateDoc(doc(cust, 'orderRequests/req_seed_a'), {
            status: 'rejected',
            updatedAt: serverTimestamp(),
          }),
        );
        await assertFails(deleteDoc(doc(cust, 'orderRequests/req_seed_a')));
        return { actual: 'DENY' };
      },
    );

    // ==================== INV-01 .. INV-07 ====================
    await runCase(
      {
        id: 'INV-01',
        category: 'Inventory & Cancellation',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'ATOMIC BATCH menu stock deduction + order promotion',
        targetPath: '/menu/item_inv01 + /orderRequests/req_inv01 + /orders/ord_req_inv01 + /orderNumbers/PM-710001',
        expected: 'ALLOW',
        rulesCondition: 'isValidMenuItem() + isValidPromotedOrderCreate() atomic transaction',
      },
      async () => {
        await seedDoc('menu/item_inv01', {
          name: 'Tracked Item',
          category: 'coffee',
          price: 20,
          description: 'Stock tracked',
          inStock: true,
          stockQuantity: 10,
          stockCount: 10,
          imageUrl: 'https://example.com/inv.jpg',
          storagePath: 'menu/inv.jpg',
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        await seedDoc('orderRequests/req_inv01', {
          requestId: 'req_inv01',
          requestReference: 'REQ-INV01',
          customerUid: 'cust_a',
          customerName: 'Cust A',
          customerContact: '+966500001111',
          orderType: 'pickup',
          currency: 'SAR',
          status: 'verified',
          reviewStatus: 'verified',
          reviewedBy: ALLOWLISTED_UID_1,
          reviewedAt: baseTs,
          verifiedBy: ALLOWLISTED_UID_1,
          verifiedAt: baseTs,
          verifiedItems: makeVerifiedItems('item_inv01', 2),
          verifiedPricing: makeVerifiedPricing(40),
          verifiedTotalSar: 40,
          requestSource: 'customer-app-spark',
          items: [{ itemId: 'item_inv01', quantity: 2 }],
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        const batch = writeBatch(adm);
        batch.update(doc(adm, 'menu/item_inv01'), {
          stockQuantity: 8,
          stockCount: 8,
          inStock: true,
          updatedAt: serverTimestamp(),
        });
        batch.update(doc(adm, 'orderRequests/req_inv01'), {
          status: 'order_created',
          reviewStatus: 'approved',
          approvedOrderId: 'ord_req_inv01',
          approvedOrderNumber: 'PM-710001',
          approvedBy: ALLOWLISTED_UID_1,
          approvedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(
          doc(adm, 'orders/ord_req_inv01'),
          makePromotedOrderData({
            requestId: 'req_inv01',
            orderNumber: 'PM-710001',
            customerUid: 'cust_a',
            adminUid: ALLOWLISTED_UID_1,
            serverTimestamp,
            itemId: 'item_inv01',
            qty: 2,
          }),
        );
        batch.set(doc(adm, 'orderNumbers/PM-710001'), {
          orderNumber: 'PM-710001',
          orderId: 'ord_req_inv01',
          requestId: 'req_inv01',
          customerUid: 'cust_a',
          createdAt: serverTimestamp(),
        });
        await assertSucceeds(batch.commit());
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'INV-02',
        category: 'Inventory & Cancellation',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'UPDATE /menu/item_inv02 invalid stock states',
        targetPath: '/menu/item_inv02',
        expected: 'DENY',
        rulesCondition: 'isValidMenuItem() stockQuantity/stockCount/inStock invariants',
      },
      async () => {
        await seedDoc('menu/item_inv02', {
          name: 'Stock Check',
          category: 'coffee',
          price: 20,
          description: 'Stock check',
          inStock: true,
          stockQuantity: 5,
          stockCount: 5,
          imageUrl: 'https://example.com/inv2.jpg',
          storagePath: 'menu/inv2.jpg',
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        await assertFails(updateDoc(doc(adm, 'menu/item_inv02'), { stockQuantity: -1, stockCount: -1, updatedAt: serverTimestamp() }));
        await assertFails(updateDoc(doc(adm, 'menu/item_inv02'), { stockQuantity: 0, stockCount: 0, inStock: true, updatedAt: serverTimestamp() }));
        await assertFails(updateDoc(doc(adm, 'menu/item_inv02'), { stockQuantity: 100001, stockCount: 100001, updatedAt: serverTimestamp() }));
        await assertFails(updateDoc(doc(adm, 'menu/item_inv02'), { stockQuantity: 4, stockCount: 5, updatedAt: serverTimestamp() }));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'INV-03',
        category: 'Inventory & Cancellation',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'Duplicate /orderNumbers claim, /inventoryReconciliations create, and re-promotion',
        targetPath: '/orderNumbers/PM-900001, /inventoryReconciliations/ord_recon_seed_01, /orderRequests/req_inv01',
        expected: 'DENY',
        rulesCondition: 'update:false on orderNumbers; !exists() on inventoryReconciliations; terminal transition guard',
      },
      async () => {
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        await assertFails(
          setDoc(doc(adm, 'orderNumbers/PM-900001'), {
            orderNumber: 'PM-900001',
            orderId: 'ord_dup_01',
            requestId: 'req_dup_01',
            customerUid: 'cust_a',
            createdAt: serverTimestamp(),
          }),
        );
        await assertFails(
          setDoc(
            doc(adm, 'inventoryReconciliations/ord_recon_seed_01'),
            makeReconciliationData({
              orderId: 'ord_recon_seed_01',
              orderNumber: 'PM-900099',
              sourceRequestId: 'req_recon_seed_01',
              status: 'reconciliation_completed',
              adminUid: ALLOWLISTED_UID_1,
              serverTimestamp,
            }),
          ),
        );
        await assertFails(
          updateDoc(doc(adm, 'orderRequests/req_inv01'), {
            status: 'order_created',
            reviewStatus: 'approved',
            updatedAt: serverTimestamp(),
          }),
        );
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'INV-04',
        category: 'Inventory & Cancellation',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'ATOMIC BATCH official order Cancelled + /inventoryReconciliations + /orders/auditLogs',
        targetPath: '/orders/ord_inv04 + /inventoryReconciliations/ord_inv04 + /orders/ord_inv04/auditLogs/log_cancel_01',
        expected: 'ALLOW',
        rulesCondition: 'isValidOrderCancellationFields() + existsAfter()/getAfter() + isValidOrderAuditLog()',
      },
      async () => {
        await seedDoc('orders/ord_inv04', {
          orderNumber: 'PM-740004',
          customerUid: 'cust_a',
          customerName: 'Cust A',
          customerContact: '+966500001111',
          items: makeOrderLineItems('item_qa_01', 2),
          totalBill: 40,
          status: 'Pending',
          sourceRequestId: 'req_inv04',
          createdAt: baseTs,
          updatedAt: baseTs,
        });
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        const batch = writeBatch(adm);
        batch.update(doc(adm, 'orders/ord_inv04'), {
          status: 'Cancelled',
          cancelledBy: ALLOWLISTED_UID_1,
          cancelledByEmail: ALLOWLISTED_EMAIL_1,
          cancelledAt: serverTimestamp(),
          cancellationReason: 'Customer requested cancellation',
          stockRestored: true,
          reconciliationStatus: 'reconciliation_completed',
          updatedAt: serverTimestamp(),
        });
        batch.set(
          doc(adm, 'inventoryReconciliations/ord_inv04'),
          makeReconciliationData({
            orderId: 'ord_inv04',
            orderNumber: 'PM-740004',
            sourceRequestId: 'req_inv04',
            status: 'reconciliation_completed',
            adminUid: ALLOWLISTED_UID_1,
            serverTimestamp,
          }),
        );
        batch.set(doc(adm, 'orders/ord_inv04/auditLogs/log_cancel_01'), {
          id: 'log_cancel_01',
          orderId: 'ord_inv04',
          orderNumber: 'PM-740004',
          sourceRequestId: 'req_inv04',
          action: 'order_cancelled',
          actorUid: ALLOWLISTED_UID_1,
          actorEmail: ALLOWLISTED_EMAIL_1,
          actorRole: 'admin',
          fromStatus: 'Pending',
          toStatus: 'Cancelled',
          stockRestored: true,
          reconciliationStatus: 'reconciliation_completed',
          reason: 'Customer requested cancellation',
          createdAtIso: VERIFIED_ISO,
          createdAt: serverTimestamp(),
        });
        await assertSucceeds(batch.commit());
        return { actual: 'ALLOW' };
      },
    );

    await runCase(
      {
        id: 'INV-05',
        category: 'Inventory & Cancellation',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'Cancel official order WITHOUT reconciliation doc and WITH mismatched reconciliationStatus',
        targetPath: '/orders/ord_inv05a, /orders/ord_inv05b',
        expected: 'DENY',
        rulesCondition: 'existsAfter()/getAfter() /inventoryReconciliations/{orderId}',
      },
      async () => {
        for (const [id, num] of [
          ['ord_inv05a', 'PM-750001'],
          ['ord_inv05b', 'PM-750002'],
        ]) {
          await seedDoc(`orders/${id}`, {
            orderNumber: num,
            customerUid: 'cust_a',
            customerName: 'Cust A',
            customerContact: '+966500001111',
            items: makeOrderLineItems('item_qa_01', 2),
            totalBill: 40,
            status: 'Pending',
            sourceRequestId: `req_${id}`,
            createdAt: baseTs,
            updatedAt: baseTs,
          });
        }
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        await assertFails(
          updateDoc(doc(adm, 'orders/ord_inv05a'), {
            status: 'Cancelled',
            cancelledBy: ALLOWLISTED_UID_1,
            cancelledAt: serverTimestamp(),
            stockRestored: true,
            reconciliationStatus: 'reconciliation_completed',
            updatedAt: serverTimestamp(),
          }),
        );
        const batch = writeBatch(adm);
        batch.update(doc(adm, 'orders/ord_inv05b'), {
          status: 'Cancelled',
          cancelledBy: ALLOWLISTED_UID_1,
          cancelledAt: serverTimestamp(),
          stockRestored: true,
          reconciliationStatus: 'reconciliation_completed',
          updatedAt: serverTimestamp(),
        });
        batch.set(
          doc(adm, 'inventoryReconciliations/ord_inv05b'),
          makeReconciliationData({
            orderId: 'ord_inv05b',
            orderNumber: 'PM-750002',
            sourceRequestId: 'req_ord_inv05b',
            status: 'inventory_reconciliation_pending',
            adminUid: ALLOWLISTED_UID_1,
            serverTimestamp,
            restored: false,
            resolutionState: 'missing_menu_doc',
          }),
        );
        await assertFails(batch.commit());
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'INV-06',
        category: 'Inventory & Cancellation',
        authState: 'allowlisted admin',
        tokenClaims: adminTokenClaims,
        operation: 'Second cancellation / transition out of Cancelled and Completed',
        targetPath: '/orders/ord_inv06_can, /orders/ord_inv06_cmp',
        expected: 'DENY',
        rulesCondition: "isAllowedOrderStatusTransition() prevStatus in ['Pending','Preparing','Ready']",
      },
      async () => {
        for (const [id, status, num] of [
          ['ord_inv06_can', 'Cancelled', 'PM-760001'],
          ['ord_inv06_cmp', 'Completed', 'PM-760002'],
        ]) {
          await seedDoc(`orders/${id}`, {
            orderNumber: num,
            customerUid: 'cust_a',
            customerName: 'Cust A',
            customerContact: '+966500001111',
            items: makeOrderLineItems('item_qa_01', 1),
            totalBill: 20,
            status,
            sourceRequestId: `req_${id}`,
            createdAt: baseTs,
            updatedAt: baseTs,
          });
        }
        const adm = authCtx(ALLOWLISTED_UID_1, adminTokenClaims);
        await assertFails(updateDoc(doc(adm, 'orders/ord_inv06_can'), { status: 'Preparing', updatedAt: serverTimestamp() }));
        await assertFails(updateDoc(doc(adm, 'orders/ord_inv06_cmp'), { status: 'Cancelled', updatedAt: serverTimestamp() }));
        return { actual: 'DENY' };
      },
    );

    await runCase(
      {
        id: 'INV-07',
        category: 'Inventory & Cancellation',
        authState: 'Customer A',
        tokenClaims: custAClaims,
        operation: 'CREATE audit logs + DELETE official /orders/ord_req_seed_a',
        targetPath: '/orderRequests/req_seed_a/auditLogs/a1, /orderRequestAuditLogs/a1, /orders/ord_req_seed_a/auditLogs/a1, /orders/ord_req_seed_a',
        expected: 'DENY',
        rulesCondition: 'isAdmin() required on auditLog create; /orders delete: if false',
      },
      async () => {
        const cust = authCtx('cust_a', custAClaims);
        await assertFails(
          setDoc(doc(cust, 'orderRequests/req_seed_a/auditLogs/a1'), {
            requestId: 'req_seed_a',
            action: 'start_review',
            adminUid: 'cust_a',
            createdAt: serverTimestamp(),
          }),
        );
        await assertFails(
          setDoc(doc(cust, 'orderRequestAuditLogs/a1'), {
            requestId: 'req_seed_a',
            action: 'start_review',
            adminUid: 'cust_a',
            createdAt: serverTimestamp(),
          }),
        );
        await assertFails(
          setDoc(doc(cust, 'orders/ord_req_seed_a/auditLogs/a1'), {
            id: 'a1',
            orderId: 'ord_req_seed_a',
            action: 'order_cancelled',
            actorUid: 'cust_a',
            actorRole: 'admin',
            toStatus: 'Cancelled',
            createdAtIso: VERIFIED_ISO,
            createdAt: serverTimestamp(),
          }),
        );
        await assertFails(deleteDoc(doc(cust, 'orders/ord_req_seed_a')));
        return { actual: 'DENY' };
      },
    );
  } catch (err) {
    report.fatalError = err && err.stack ? err.stack : String(err);
    console.error('FATAL:', report.fatalError);
  } finally {
    if (testEnv) {
      await testEnv.cleanup();
    }
    report.finishedAt = new Date().toISOString();
    report.summary.total = report.tests.length;
    report.summary.passed = report.tests.filter((t) => t.status === 'PASS').length;
    report.summary.failed = report.tests.filter((t) => t.status === 'FAIL').length;
    report.summary.blocked = report.tests.filter((t) => t.status === 'BLOCKED').length;
    report.summary.evaluationErrors = report.evaluationErrors.length;

    fs.mkdirSync(path.dirname(path.resolve(REPORT_PATH)), { recursive: true });
    fs.writeFileSync(path.resolve(REPORT_PATH), JSON.stringify(report, null, 2) + '\n', 'utf8');

    console.log(
      `\nSummary: total=${report.summary.total} passed=${report.summary.passed} failed=${report.summary.failed} blocked=${report.summary.blocked} evaluationErrors=${report.summary.evaluationErrors}`,
    );
    console.log(`JSON report written: ${REPORT_PATH}`);
  }

  if (
    report.fatalError ||
    report.summary.failed > 0 ||
    report.summary.blocked > 0 ||
    report.summary.evaluationErrors > 0 ||
    report.summary.total !== 40
  ) {
    process.exit(1);
  }
}

run();
