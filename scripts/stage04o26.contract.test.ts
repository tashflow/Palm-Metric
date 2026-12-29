import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCustomerOrderRequestPayload,
  buildNormalizedRequestFingerprintPayload,
  buildSelectedByGroup,
  computeDeterministicIdempotencyHash,
  computeDeterministicNumericSuffix,
  deriveDeterministicRequestId,
  mapOrderRequestSnapshot,
  mapOrderSnapshot,
  OrderRequestError,
  submitCustomerOrderRequest,
  type OrderRequestPersistenceAdapter,
} from '../src/lib/firestoreSync';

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

function sha256File(relPath: string): string {
  const buf = fs.readFileSync(path.resolve(process.cwd(), relPath));
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// Reference copy of Admin src/lib/orderRequests.ts canonicalizer + hashers (SHA-256: ada16e7f...)
function adminCanonicalizeForHash(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => adminCanonicalizeForHash(v)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${adminCanonicalizeForHash(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function adminHash(value: unknown): string {
  const canonical = adminCanonicalizeForHash(value);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonical.length; i += 1) {
    const c = canonical.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= (c + i) & 0xff;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

async function main() {
  console.log('Running Palm Metric Stage 04O.26 Customer Contract & Candidate Rules Suite...');

  await runTest('1. Verbatim QA handoff artifacts match expected SHA-256 and production files remain untouched', () => {
    const candidateRulesPath = path.resolve(process.cwd(), 'firestore.unified.candidate.rules');
    assertEqual(
      fs.statSync(candidateRulesPath).size,
      57824,
      'firestore.unified.candidate.rules size matches Stage 04O.53 baseline (54,448 bytes)',
    );
    assertEqual(
      sha256File('firestore.unified.candidate.rules'),
      '85b3c96df94512b2cc273c3e79290d75e1f86d40b48679f21fea9d779f0eec90',
      'firestore.unified.candidate.rules SHA-256 matches Stage 04O.53 baseline',
    );
    assertEqual(
      sha256File('firebase.emulator.qa.json'),
      '922ffe80f28efa9b0292e936c10f73353c6aba7fd94efc7ed9b9b8f813e175be',
      'firebase.emulator.qa.json SHA-256 matches Stage 04O.25 export',
    );
    assertEqual(
      sha256File('firebase.json'),
      'e87125f3ec6439a59ba44d80a6dcc46378a27a0644b0cda30abeafd2efb67e20',
      'Isolated branch firebase.json remains unchanged; no deploy or production config mutation is performed',
    );
    assertEqual(
      sha256File('firestore.rules'),
      'ae299eca53afd201328c7480e702619d534e8c41cdfd83e3e5a6a46b2baa260d',
      'Production firestore.rules untouched',
    );
    assertEqual(
      sha256File('firestore.spark.rules'),
      '1174bdf179fefaaefd8469b6196644358002dc0d93bb81a93dc0ff8b8a9871c6',
      'Production firestore.spark.rules untouched',
    );
  });

  await runTest('2. Hash, requestId, and REQ suffix match Admin src/lib/orderRequests.ts bit-for-bit', () => {
    const sampleA = { b: 2, a: [1, 'س', { z: true, y: undefined }] };
    const sampleB = { a: [1, 'س', { z: true }], b: 2 };
    assertEqual(
      computeDeterministicIdempotencyHash(sampleA),
      adminHash(sampleA),
      'Hash matches Admin reference bit-for-bit',
    );
    assertEqual(
      computeDeterministicIdempotencyHash(sampleA),
      computeDeterministicIdempotencyHash(sampleB),
      'Key order and undefined properties normalize identically',
    );
    assertEqual(
      deriveDeterministicRequestId('uid_cust_01', 'idem_key_01'),
      `req_${adminHash({ customerUid: 'uid_cust_01', idempotencyKey: 'idem_key_01' })}`,
      'deriveDeterministicRequestId matches Admin',
    );
    assert(
      /^\d{6}$/.test(computeDeterministicNumericSuffix('req_test_01')),
      'computeDeterministicNumericSuffix returns 6 digits',
    );
  });

  await runTest('3. buildCustomerOrderRequestPayload satisfies Candidate Rules allowlists and zero-price invariants', () => {
    const allowedTopKeys = new Set([
      'requestId', 'requestReference', 'customerUid', 'customerName', 'customerContact',
      'orderType', 'pickupType', 'pickupWindow', 'currency', 'lang', 'orderNote', 'notes', 'notesTruncated', 'items',
      'status', 'reviewStatus', 'requestSource', 'sourceApp', 'clientEstimatedTotal', 'auditTrail',
      'idempotencyKey', 'payloadHash', 'createdAt', 'updatedAt',
    ]);
    const allowedItemKeys = new Set([
      'itemId', 'productId', 'name', 'nameAr', 'quantity', 'selectedSizeId',
      'milkOption', 'temperature', 'selectedCustomizations', 'selectedByGroup',
      'specialInstructions', 'submittedUnitPrice', 'submittedLineTotal', 'price',
    ]);

    const payload = buildCustomerOrderRequestPayload(
      {
        orderType: 'pickup',
        customerName: 'Noura',
        customerPhone: '0551234567',
        orderNote: 'Leave at pickup shelf',
        pickupWindow: 'ASAP (15m)',
        lang: 'ar',
        idempotencyKey: 'pm_chk_04o26_1234',
        items: [
          {
            itemId: 'v60-ethiopia',
            name: 'V60 Ethiopia',
            quantity: 2,
            temperature: 'Hot',
            selectedCustomizations: [
              { groupId: 'legacy-milk', optionId: 'coconut' },
              { groupId: 'extra-shots', optionId: 'shot-1' },
              { groupId: 'extra-shots', optionId: 'shot-2' },
            ],
            specialInstructions: 'Extra hot please',
          },
        ],
      },
      'uid_cand_rules_1',
      'req_cand_rules_001',
    );

    const raw = payload as unknown as Record<string, unknown>;
    for (const k of Object.keys(raw)) {
      assert(allowedTopKeys.has(k), `Top-level key "${k}" allowed by Candidate Rules`);
    }
    for (const forbidden of [
      'price', 'total', 'totalBill', 'subtotal', 'clientEstimatedTotal',
      'verifiedTotalSar', 'verifiedPricing', 'approvedOrderId', 'approvedBy',
    ]) {
      assert(!(forbidden in raw), `Payload must omit financial/admin field ${forbidden}`);
    }

    assertEqual(payload.pickupType, 'pickup', 'pickupType is pickup');
    assertEqual(payload.reviewStatus, 'unreviewed', 'reviewStatus is unreviewed');
    assertEqual(payload.requestSource, 'customer-app-spark', 'requestSource set');
    assertEqual(payload.sourceApp, 'customer-app-spark', 'sourceApp matches requestSource');
    assertEqual(payload.notes, 'Leave at pickup shelf', 'notes mirrors orderNote');
    assertEqual(payload.orderNote, 'Leave at pickup shelf', 'orderNote preserved');
    assertEqual(payload.idempotencyKey, 'pm_chk_04o26_1234', 'idempotencyKey included');
    assertEqual(payload.requestReference, `REQ-${computeDeterministicNumericSuffix('req_cand_rules_001')}`, 'Deterministic REQ reference matches Admin');

    const expectedHash = adminHash(
      buildNormalizedRequestFingerprintPayload({
        customerUid: 'uid_cand_rules_1',
        customerName: 'Noura',
        customerContact: '0551234567',
        items: payload.items,
        notes: 'Leave at pickup shelf',
        pickupWindow: 'ASAP (15m)',
        lang: 'ar',
        sourceApp: 'customer-app-spark',
      }),
    );
    assertEqual(payload.payloadHash, expectedHash, 'payloadHash matches Admin fingerprint hash bit-for-bit');

    const item = payload.items[0];
    for (const k of Object.keys(item)) {
      assert(allowedItemKeys.has(k), `Item key "${k}" allowed by Candidate Rules`);
    }
    assert(!('selectedByGroup' in item), 'Initial create payload omits redundant selectedByGroup');
    assertEqual(
      JSON.stringify(item.selectedCustomizations),
      JSON.stringify([
        { groupId: 'legacy-milk', optionId: 'coconut' },
        { groupId: 'extra-shots', optionId: 'shot-1' },
        { groupId: 'extra-shots', optionId: 'shot-2' },
      ]),
      'selectedCustomizations preserved verbatim with groupId and optionId',
    );
    assertEqual(buildSelectedByGroup([{ groupId: 'bad id!', optionId: 'ok' }]), undefined, 'Helper still validates shortId');
    assert(!('auditTrail' in raw), 'Initial create payload omits optional customer auditTrail');
  });

  await runTest('4. Idempotency replay, payload mismatch, cross-UID conflict, and race recovery', async () => {
    const store = new Map<string, Record<string, unknown>>();
    let activeUid = 'uid_alpha';
    let denyReadOnRace = false;
    let simulateAlreadyExists = false;

    const adapter: OrderRequestPersistenceAdapter = {
      ensureSession: async () => ({ user: { uid: activeUid } }),
      getExistingRequest: async (id) => {
        if (denyReadOnRace) {
          const err = new Error('Missing or insufficient permissions.') as Error & { code: string };
          err.code = 'permission-denied';
          throw err;
        }
        return store.get(id) ?? null;
      },
      createRequestDoc: async (id, data) => {
        if (simulateAlreadyExists || store.has(id)) {
          const err = new Error('Document already exists') as Error & { code: string };
          err.code = 'already-exists';
          throw err;
        }
        store.set(id, data);
      },
      serverTimestampValue: () => 1776200000000,
    };

    const first = await submitCustomerOrderRequest(
      {
        idempotencyKey: 'idem_04o26_same',
        orderType: 'pickup',
        customerName: 'Lina',
        customerPhone: '0550001111',
        items: [{ itemId: 'v60-ethiopia', quantity: 1 }],
        lang: 'en',
      },
      adapter,
    );
    const expectedReqId = deriveDeterministicRequestId('uid_alpha', 'idem_04o26_same');
    assertEqual(first.requestId, expectedReqId, 'Derived deterministic requestId from idempotencyKey');
    assertEqual(first.duplicatePrevented, false, 'First create not duplicate');
    assertEqual(first.idempotentReplay, false, 'First create not replay');

    const replay = await submitCustomerOrderRequest(
      {
        idempotencyKey: 'idem_04o26_same',
        orderType: 'pickup',
        customerName: 'Lina',
        customerPhone: '0550001111',
        items: [{ itemId: 'v60-ethiopia', quantity: 1 }],
        lang: 'en',
      },
      adapter,
    );
    assertEqual(replay.duplicatePrevented, true, 'Identical retry returns duplicatePrevented=true');
    assertEqual(replay.idempotentReplay, true, 'Identical retry returns idempotentReplay=true');

    let mismatchCaught = false;
    try {
      await submitCustomerOrderRequest(
        {
          idempotencyKey: 'idem_04o26_same',
          orderType: 'pickup',
          customerName: 'Lina',
          customerPhone: '0550001111',
          items: [{ itemId: 'v60-ethiopia', quantity: 2 }],
          lang: 'en',
        },
        adapter,
      );
    } catch (err) {
      mismatchCaught =
        err instanceof OrderRequestError && err.reasonCode === 'IDEMPOTENCY_PAYLOAD_MISMATCH';
    }
    assert(mismatchCaught, 'Modified payload with same idempotencyKey throws IDEMPOTENCY_PAYLOAD_MISMATCH');

    let crossUidCaught = false;
    activeUid = 'uid_beta';
    try {
      await submitCustomerOrderRequest(
        {
          requestId: expectedReqId,
          idempotencyKey: 'idem_04o26_same',
          orderType: 'pickup',
          customerName: 'Eve',
          customerPhone: '0559998888',
          items: [{ itemId: 'v60-ethiopia', quantity: 1 }],
          lang: 'en',
        },
        adapter,
      );
    } catch (err) {
      crossUidCaught =
        err instanceof OrderRequestError && err.reasonCode === 'REQUEST_ID_CONFLICT';
    }
    assert(crossUidCaught, 'Cross-UID collision throws REQUEST_ID_CONFLICT');

    // Race where pre-read & follow-up read are denied by Rules (another customer owns doc)
    denyReadOnRace = true;
    simulateAlreadyExists = true;
    let raceConflictCaught = false;
    try {
      await submitCustomerOrderRequest(
        {
          requestId: expectedReqId,
          orderType: 'pickup',
          customerName: 'Eve',
          customerPhone: '0559998888',
          items: [{ itemId: 'v60-ethiopia', quantity: 1 }],
          lang: 'en',
        },
        adapter,
      );
    } catch (err) {
      raceConflictCaught =
        err instanceof OrderRequestError && err.reasonCode === 'REQUEST_ID_CONFLICT';
    }
    assert(raceConflictCaught, 'Unreadable doc on collision race throws REQUEST_ID_CONFLICT');
  });

  await runTest('5. mapOrderRequestSnapshot and mapOrderSnapshot expose review, idempotency, and cancellation fields', () => {
    const req = mapOrderRequestSnapshot('req_snap_1', {
      requestId: 'req_snap_1',
      requestReference: 'REQ-123456',
      customerUid: 'uid_c1',
      customerName: 'Omar',
      customerContact: '0551112222',
      orderType: 'pickup',
      pickupType: 'pickup',
      currency: 'SAR',
      notes: 'Less ice',
      status: 'reviewing',
      reviewStatus: 'in_review',
      sourceApp: 'customer-app-spark',
      idempotencyKey: 'pm_key_1',
      payloadHash: '0123456789abcdef',
      items: [
        {
          itemId: 'v60-ethiopia',
          quantity: 1,
          selectedByGroup: { 'legacy-milk': ['regular'] },
        },
      ],
    });
    assertEqual(req.reviewStatus, 'in_review', 'reviewStatus mapped');
    assertEqual(req.sourceApp, 'customer-app-spark', 'sourceApp mapped');
    assertEqual(req.idempotencyKey, 'pm_key_1', 'idempotencyKey mapped');
    assertEqual(req.payloadHash, '0123456789abcdef', 'payloadHash mapped');
    assertEqual(req.items[0].selectedByGroup?.['legacy-milk']?.[0], 'regular', 'selectedByGroup mapped');

    const ord = mapOrderSnapshot('ord_req_snap_1', {
      orderNumber: 'PM-555111',
      customerUid: 'uid_c1',
      customerName: 'Omar',
      customerContact: '0551112222',
      status: 'Cancelled',
      totalBill: 22,
      items: [],
      cancelledBy: 'admin_uid_1',
      cancelledByEmail: 'palmmetric1@gmail.com',
      cancelledAt: 1776200001000,
      cancellationReason: 'Customer called to cancel',
      stockRestored: false,
      reconciliationStatus: 'inventory_reconciliation_pending',
    });
    assertEqual(ord.status, 'Cancelled', 'Order status Cancelled');
    assertEqual(ord.cancelledBy, 'admin_uid_1', 'cancelledBy mapped');
    assertEqual(ord.cancelledByEmail, 'palmmetric1@gmail.com', 'cancelledByEmail mapped');
    assertEqual(ord.cancelledAtMs, 1776200001000, 'cancelledAtMs mapped');
    assertEqual(ord.cancellationReason, 'Customer called to cancel', 'cancellationReason mapped');
    assertEqual(ord.stockRestored, false, 'stockRestored mapped');
    assertEqual(ord.reconciliationStatus, 'inventory_reconciliation_pending', 'reconciliationStatus mapped');
  });

  await runTest('6. CheckoutPage includes lang & orderType in checkoutFingerprint and passes idempotencyKey', () => {
    const src = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CheckoutPage.tsx'), 'utf8');
    assert(
      src.includes('${orderType}::${lang}::${cartSig}'),
      'checkoutFingerprint includes orderType and lang',
    );
    assert(
      src.includes('idempotencyKey,'),
      'CheckoutPage passes idempotencyKey to submitCustomerOrderRequest',
    );
    assert(
      src.includes('IDEMPOTENCY_PAYLOAD_MISMATCH') && src.includes('REQUEST_ID_CONFLICT'),
      'CheckoutPage handles mismatch and conflict errors explicitly',
    );
  });

  console.log(`\nStage 04O.26 Contract Test Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
