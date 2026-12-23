import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_EMAILS,
  ADMIN_UIDS,
  isVerifiedAdminActor,
} from '../src/lib/adminAuth';
import {
  buildCustomerOrderRequestPayload,
  mapOrderRequestSnapshot,
  mapOrderSnapshot,
  normalizeOrderRequestStatus,
  submitCustomerOrderRequest,
  type OrderRequestPersistenceAdapter,
} from '../src/lib/firestoreSync';
import { buildBilingualOrderRequestWhatsAppSummary } from '../src/lib/whatsapp';

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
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

async function main() {
  console.log('Running Palm Metric Stage 04M.2 Customer Integration Verification Suite...');

  await runTest('1. Zero-price Customer /orderRequests payload excludes all financial/admin fields', () => {
    const payload = buildCustomerOrderRequestPayload(
      {
        orderType: 'pickup',
        customerName: 'Faisal Al-Harbi',
        customerPhone: '0506439172',
        orderNote: 'Light ice',
        lang: 'ar',
        items: [
          {
            itemId: 'v60-ethiopia-hot-cold',
            name: 'Ethiopia Hot / Cold',
            nameAr: 'إثيوبيا (حار / بارد)',
            quantity: 2,
            temperature: 'Cold',
            milkOption: 'none',
            selectedSizeId: 'regular',
            specialInstructions: 'No sugar',
          },
        ],
      },
      'anon_cust_uid_04m2',
      'req_stage04m2_001',
    );

    assertEqual(payload.requestId, 'req_stage04m2_001', 'requestId matches');
    assert(typeof payload.requestReference === 'string' && /^REQ-[a-zA-Z0-9_-]+$/.test(payload.requestReference), 'requestReference follows REQ- format');
    assertEqual(payload.orderType, 'pickup', 'orderType is pickup');
    assertEqual(payload.currency, 'SAR', 'currency is SAR');
    assertEqual(payload.status, 'pending_review', 'initial status is pending_review');
    assertEqual(payload.requestSource, 'customer-app-spark', 'requestSource identifies Customer Spark app');

    const raw = payload as unknown as Record<string, unknown>;
    for (const forbidden of [
      'total',
      'totalBill',
      'subtotal',
      'verifiedTotalSar',
      'verifiedPricing',
      'approvedOrderId',
      'approvedBy',
      'auditTrail',
    ]) {
      assert(!(forbidden in raw), `Payload must omit ${forbidden}`);
    }
    const lineRaw = payload.items[0] as unknown as Record<string, unknown>;
    assert(!('price' in lineRaw) && !('unitPrice' in lineRaw), 'Line item omits client price');
  });

  await runTest('2. Duplicate checkout retry returns duplicatePrevented idempotently', async () => {
    const store = new Map<string, Record<string, unknown>>();
    const adapter: OrderRequestPersistenceAdapter = {
      ensureSession: async () => ({ user: { uid: 'cust_retry_1' } }),
      getExistingRequest: async (id) => store.get(id) ?? null,
      createRequestDoc: async (id, docData) => {
        store.set(id, docData);
      },
      serverTimestampValue: () => 1776100000000,
    };

    const first = await submitCustomerOrderRequest(
      {
        requestId: 'req_retry_check_01',
        orderType: 'pickup',
        customerName: 'Noura',
        customerPhone: '0551234567',
        items: [{ itemId: 'cotd-small', quantity: 1 }],
      },
      adapter,
    );
    assertEqual(first.duplicatePrevented, false, 'First create sets duplicatePrevented=false');

    const second = await submitCustomerOrderRequest(
      {
        requestId: 'req_retry_check_01',
        orderType: 'pickup',
        customerName: 'Noura',
        customerPhone: '0551234567',
        items: [{ itemId: 'cotd-small', quantity: 1 }],
      },
      adapter,
    );
    assertEqual(second.duplicatePrevented, true, 'Retry detects existing doc and prevents duplicate write');
    assertEqual(store.size, 1, 'Store contains strictly one /orderRequests doc');
  });

  await runTest('3. OrderTracker normalizes legacy Admin statuses (under_review -> reviewing) and verifiedPricing aliases', () => {
    assertEqual(normalizeOrderRequestStatus('under_review'), 'reviewing', 'under_review normalizes to reviewing');
    assertEqual(normalizeOrderRequestStatus('reviewing'), 'reviewing', 'reviewing stays reviewing');
    assertEqual(normalizeOrderRequestStatus('order_created'), 'order_created', 'order_created preserved');

    const adminShapedReq = mapOrderRequestSnapshot('req_from_admin_1', {
      requestId: 'req_from_admin_1',
      requestReference: 'REQ-ADM001',
      customerUid: 'cust_uid_a',
      customerName: 'Tariq',
      customerContact: '0500001111',
      orderType: 'pickup',
      currency: 'SAR',
      notes: 'Extra cup',
      sourceApp: 'palm-metric-customer-preview',
      status: 'under_review',
      verifiedPricing: {
        currency: 'SAR',
        orderType: 'pickup',
        subtotalSar: 20,
        discountSar: 0,
        taxSar: 0,
        totalSar: 20,
        items: [
          {
            itemId: 'v60-ethiopia-hot-cold',
            name: 'Ethiopia',
            quantity: 1,
            unitPriceSar: 20,
            lineTotalSar: 20,
          },
        ],
      },
      items: [{ itemId: 'v60-ethiopia-hot-cold', quantity: 1 }],
    });

    assertEqual(adminShapedReq.status, 'reviewing', 'Maps under_review to reviewing');
    assertEqual(adminShapedReq.requestNumber, 'REQ-ADM001', 'Accepts requestReference');
    assertEqual(adminShapedReq.orderNote, 'Extra cup', 'Falls back cleanly to notes');
    assertEqual(adminShapedReq.verifiedTotalSar, 20, 'Normalizes verifiedPricing.totalSar -> verifiedTotalSar');
    assertEqual(adminShapedReq.verifiedPricing?.totalBillSar, 20, 'Normalizes verifiedPricing.totalBillSar');
  });

  await runTest('4. Map promoted Admin /orders document + legacy /orders backward compatibility', () => {
    const promoted = mapOrderSnapshot('ord_req_1', {
      orderNumber: 'PM-543210',
      customerUid: 'cust_1',
      customerName: 'Salma',
      customerContact: '0501234567',
      items: [{ itemId: 'espresso-single', name: 'Espresso', price: 12, quantity: 1 }],
      subtotal: 12,
      discountTotal: 0,
      taxTotal: 0,
      totalBill: 12,
      currency: 'SAR',
      orderType: 'pickup',
      status: 'Preparing',
      sourceRequestId: 'req_1',
      paymentMethod: 'pay_on_pickup',
      paymentStatus: 'unpaid',
      createdAt: 1776100001000,
    });
    assertEqual(promoted.sourceRequestId, 'req_1', 'Promoted order preserves sourceRequestId');
    assertEqual(promoted.paymentMethod, 'pay_on_pickup', 'Promoted order exposes pay_on_pickup');
    assertEqual(promoted.paymentStatus, 'unpaid', 'Promoted order exposes unpaid');
    assertEqual(promoted.total, 12, 'Maps totalBill to total');

    const legacy = mapOrderSnapshot('ord_old_1', {
      orderNumber: 'PM-111222',
      customerName: 'Legacy User',
      customerPhone: '0559998888',
      items: [{ itemId: 'cotd-small', name: 'COTD', price: 9, quantity: 1 }],
      total: 9,
      status: 'Completed',
    });
    assertEqual(legacy.orderType, 'pickup', 'Historical pickup order preserved');
    assertEqual(legacy.total, 9, 'Historical total field preserved');
    assertEqual(legacy.customerPhone, '0559998888', 'Historical customerPhone preserved');
  });

  await runTest('5. Allowlist parity covers BOTH UIDs and all 4 emails, blocks anonymous/unverified, and locks /admins', () => {
    assert(ADMIN_UIDS.has('39H76y4E55g5yX2uY0lE5bQ3a393'), 'Includes primary UID');
    assert(ADMIN_UIDS.has('jPgFPc8KbsXaPrdkyrbCQSFDMOP2'), 'Includes secondary UID');
    for (const email of [
      'palmmetric1@gmail.com',
      'palmmatric1@gmail.com',
      'tashfilartwork@gmail.com',
      'tashflow26@gmail.com',
    ]) {
      assert(ADMIN_EMAILS.has(email), `Includes email ${email}`);
    }

    assert(
      !isVerifiedAdminActor({
        uid: 'jPgFPc8KbsXaPrdkyrbCQSFDMOP2',
        email: 'tashflow26@gmail.com',
        emailVerified: true,
        isAnonymous: true,
        providerId: 'anonymous',
      }),
      'Rejects anonymous session even with allowlisted UID/email',
    );
    assert(
      !isVerifiedAdminActor({
        uid: 'random_uid',
        email: 'palmmetric1@gmail.com',
        emailVerified: false,
        isAnonymous: false,
        providerId: 'google.com',
      }),
      'Rejects unverified email for allowlisted email',
    );

    const sparkRules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.spark.rules'), 'utf8');
    assert(sparkRules.includes('allow create, update, delete: if false;'), 'Spark rules lock /admins writes');
    for (const uid of ADMIN_UIDS) {
      assert(sparkRules.includes(`'${uid}'`), `Spark rules include UID ${uid}`);
    }
    for (const email of ADMIN_EMAILS) {
      assert(sparkRules.includes(`'${email}'`), `Spark rules include email ${email}`);
    }
  });

  await runTest('6. WhatsApp 966506439172 request summary preserves pickup-only & pending-verification copy', () => {
    const url = buildBilingualOrderRequestWhatsAppSummary({
      requestNumber: 'REQ-M2CUST',
      requestId: 'req_m2_cust_01',
      items: [{ itemId: 'matcha-iced', name: 'Iced Matcha', nameAr: 'ماتشا مثلجة', quantity: 1 }],
      customerName: 'Reem',
      customerPhone: '0506439172',
    });
    assert(url.startsWith('https://wa.me/966506439172?text='), 'Targets official 966506439172 WhatsApp');
    const body = decodeURIComponent(url.split('?text=')[1] || '');
    assert(body.includes('Pending Admin Verification'), 'States pending Admin verification');
    assert(!body.includes('Total / الإجمالي:'), 'Does not quote unverified price');
  });

  console.log(`\nStage 04M.2 Customer Test Summary: ${passed} passed, ${failed} failed.`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Unhandled error in stage04m2.customer.test.ts:', err);
  process.exit(1);
});
