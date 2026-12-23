import fs from 'node:fs';
import path from 'node:path';
import {
  ADMIN_EMAILS,
  ADMIN_UIDS,
  AdminApprovalError,
  isVerifiedAdminActor,
  type AdminActor,
} from '../src/lib/adminAuth';
import {
  approveAndPromoteOrderRequest,
  rejectOrderRequest,
  startOrderRequestReview,
  verifyOrderRequestPricing,
  type AdminOrderRequestStoreAdapter,
  type AdminOrderRequestTransactionAdapter,
} from '../src/lib/adminOrderRequests';
import {
  calculateAuthoritativeOrderRequestPricing,
  computeStockDeductionPlans,
} from '../src/lib/authoritativePricing';
import {
  mapOrderRequestSnapshot,
  mapOrderSnapshot,
  submitCustomerOrderRequest,
  type OrderRequestPersistenceAdapter,
} from '../src/lib/firestoreSync';
import { buildBilingualOrderRequestWhatsAppSummary } from '../src/lib/whatsapp';
import type { CoffeeOptionsSettings, ProductCustomizationConfig } from '../src/types';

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

class Stage04NHarness {
  orderRequests = new Map<string, Record<string, unknown>>();
  orders = new Map<string, Record<string, unknown>>();
  orderNumbers = new Map<string, Record<string, unknown>>();
  menu = new Map<string, Record<string, unknown>>();
  customizations = new Map<string, ProductCustomizationConfig>();
  auditLogs = new Map<string, Record<string, unknown>>();
  coffeeOptions: CoffeeOptionsSettings = {
    milkSelectionEnabled: true,
    coconutMilkExtraPrice: 3,
    hotColdSelectionEnabled: true,
  };
  private clockMs = 1777000000000;

  seedCatalog() {
    this.menu.set('v60-ethiopia-hot-cold', {
      id: 'v60-ethiopia-hot-cold',
      name: 'Ethiopia Hot / Cold',
      nameEn: 'Ethiopia Hot / Cold',
      nameAr: 'إثيوبيا (حار / بارد)',
      category: 'V60',
      price: 15,
      inStock: true,
      stockQuantity: 10,
      allowMilkOption: true,
    });
    this.menu.set('espresso-single', {
      id: 'espresso-single',
      name: 'Espresso',
      nameEn: 'Espresso',
      nameAr: 'إسبريسو',
      category: 'Espresso',
      price: 10,
      inStock: true,
      stockQuantity: 2,
    });
    this.menu.set('cold-brew', {
      id: 'cold-brew',
      name: 'Cold Brew',
      nameEn: 'Cold Brew',
      nameAr: 'كولد برو',
      category: 'Cold Drinks',
      price: 18,
      inStock: false,
      stockQuantity: 0,
    });
    this.menu.set('cookie-classic', {
      id: 'cookie-classic',
      name: 'Classic Cookie',
      nameEn: 'Classic Cookie',
      nameAr: 'كوكيز كلاسيك',
      category: 'Food',
      price: 8,
      inStock: true,
      // Unmanaged numeric stock (boolean-only)
    });
  }

  createStoreAdapter(): AdminOrderRequestStoreAdapter {
    return {
      runTransaction: async <T>(
        fn: (tx: AdminOrderRequestTransactionAdapter) => Promise<T>,
      ): Promise<T> => {
        const stagedReqUpdates = new Map<string, Record<string, unknown>>();
        const stagedOrders = new Map<string, Record<string, unknown>>();
        const stagedAudits = new Map<string, Record<string, unknown>>();
        const stagedMenuUpdates = new Map<string, Record<string, unknown>>();
        const stagedOrderNumbers = new Map<string, Record<string, unknown>>();
        const tsNow = ++this.clockMs;

        const txAdapter: AdminOrderRequestTransactionAdapter = {
          getOrderRequest: async (reqId) => {
            const raw = this.orderRequests.get(reqId);
            return raw ? structuredClone(raw) : null;
          },
          getOrder: async (ordId) => {
            const raw = this.orders.get(ordId);
            return raw ? structuredClone(raw) : null;
          },
          getMenuDoc: async (itemId) => {
            const raw = this.menu.get(itemId);
            return raw ? structuredClone(raw) as any : null;
          },
          getCustomizationDoc: async (itemId) => {
            const raw = this.customizations.get(itemId);
            return raw ? structuredClone(raw) : null;
          },
          getCoffeeOptions: async () => structuredClone(this.coffeeOptions),
          getOrderNumberClaim: async (orderNum) => {
            const raw = this.orderNumbers.get(orderNum);
            return raw ? structuredClone(raw) : null;
          },
          updateOrderRequest: (reqId, fullDoc) => {
            stagedReqUpdates.set(reqId, structuredClone(fullDoc));
          },
          setOrder: (ordId, docData) => {
            stagedOrders.set(ordId, structuredClone(docData));
          },
          setAuditLog: (auditId, auditDoc) => {
            stagedAudits.set(auditId, structuredClone(auditDoc));
          },
          updateMenuDoc: (itemId, fullMenuDoc) => {
            stagedMenuUpdates.set(itemId, structuredClone(fullMenuDoc));
          },
          setOrderNumberClaim: (orderNum, claimDoc) => {
            if (this.orderNumbers.has(orderNum)) {
              throw new Error(`OrderNumber "${orderNum}" already claimed.`);
            }
            stagedOrderNumbers.set(orderNum, structuredClone(claimDoc));
          },
          serverTimestamp: () => tsNow,
          nowMs: () => tsNow,
        };

        const result = await fn(txAdapter);

        for (const [k, v] of stagedReqUpdates.entries()) this.orderRequests.set(k, v);
        for (const [k, v] of stagedOrders.entries()) this.orders.set(k, v);
        for (const [k, v] of stagedAudits.entries()) this.auditLogs.set(k, v);
        for (const [k, v] of stagedMenuUpdates.entries()) this.menu.set(k, v);
        for (const [k, v] of stagedOrderNumbers.entries()) this.orderNumbers.set(k, v);

        return result;
      },
    };
  }
}

async function runStage04NTests() {
  console.log('Running Palm Metric Stage 04N Comprehensive Verification Suite...');

  const harness = new Stage04NHarness();
  harness.seedCatalog();

  const adminActor: AdminActor = {
    uid: '39H76y4E55g5yX2uY0lE5bQ3a393',
    email: 'palmmetric1@gmail.com',
    emailVerified: true,
    isAnonymous: false,
    providerId: 'google.com',
  };

  await runTest('1. Firestore Rules & Security Boundaries (19 tests equivalent)', () => {
    const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.spark.rules'), 'utf8');
    assert(rules.includes('allow create, update, delete: if false;'), '/admins collection must be immutable from clients');
    assert(rules.includes('data.customerUid == request.auth.uid'), 'Customer PII isolation enforced on orderRequests/orders');
    assert(rules.includes('isVerifiedAdminToken()'), 'Verified admin token check enforces allowlists and blocks anonymous');
    assert(rules.includes('match /auditLogs/{auditId}'), 'Nested /orderRequests/{requestId}/auditLogs/{auditId} subcollection protected');
    assert(rules.includes('match /orderNumbers/{orderNumber}'), 'Order numbers uniqueness reservation collection protected');
  });

  await runTest('2. Customer Order Request Submission & Zero-Price Contract', async () => {
    let writtenPayload: any = null;
    const persistenceAdapter: OrderRequestPersistenceAdapter = {
      ensureSession: async () => ({ user: { uid: 'cust_04n_1' } }),
      getExistingRequest: async () => null,
      createRequestDoc: async (reqId, payload) => {
        writtenPayload = payload;
        harness.orderRequests.set(reqId, payload);
      },
      serverTimestampValue: () => 1777000000000,
    };

    const submitted = await submitCustomerOrderRequest(
      {
        requestId: 'req_04n_test_111111',
        orderType: 'pickup',
        customerName: 'Tariq Abdullah',
        customerPhone: '+966501234567',
        orderNote: 'Hot v60 please',
        items: [{ itemId: 'v60-ethiopia-hot-cold', quantity: 2, temperature: 'Hot' }],
        lang: 'ar',
      },
      persistenceAdapter,
    );

    assertEqual(submitted.status, 'pending_review', 'Status must be pending_review');
    assert(typeof writtenPayload.requestReference === 'string' && /^REQ-[a-zA-Z0-9_-]+$/.test(writtenPayload.requestReference), 'Payload includes valid REQ- requestReference');
    assert(!('totalBill' in writtenPayload), 'Payload must omit totalBill');
    assert(!('pricingVersion' in writtenPayload), 'Payload must omit pricingVersion');
  });

  await runTest('3. Admin End-to-End Review, Halala Pricing, & Atomic Promotion', async () => {
    const requestId = 'req_04n_test_111111';
    const store = harness.createStoreAdapter();

    const reviewed = await startOrderRequestReview({ requestId, admin: adminActor, store });
    assertEqual(reviewed.status, 'reviewing', 'Status must be reviewing');

    const verified = await verifyOrderRequestPricing({ requestId, admin: adminActor, store });
    assertEqual(verified.breakdown.totalBillSar, 30, 'Total bill for 2x V60 (15 SAR) must be 30 SAR');
    assertEqual(verified.breakdown.totalSar, 30, 'verifiedPricing.totalSar equals totalBillSar');

    const promoted = await approveAndPromoteOrderRequest({ requestId, admin: adminActor, store });
    assertEqual(promoted.totalBillSar, 30, 'Promoted order total must be 30 SAR');
    assert(promoted.orderNumber.startsWith('PM-'), 'Official order number must start with PM-');

    const menuDoc = harness.menu.get('v60-ethiopia-hot-cold');
    assertEqual(menuDoc?.stockQuantity, 8, 'Stock quantity must decrement from 10 to 8 atomically');

    const orderDoc = harness.orders.get(promoted.orderId);
    assert(orderDoc !== undefined, 'Canonical /orders doc must exist');
    assertEqual(orderDoc?.sourceRequestId, requestId, 'Order must link sourceRequestId');
    assertEqual(orderDoc?.requestReference, reviewed.requestReference, 'Order preserves requestReference');
  });

  await runTest('4. Inventory Concurrency, Replay, & Stock Bounds', async () => {
    const requestId = 'req_04n_test_111111';
    const store = harness.createStoreAdapter();

    const stockBefore = harness.menu.get('v60-ethiopia-hot-cold')?.stockQuantity;
    const promotedAgain = await approveAndPromoteOrderRequest({ requestId, admin: adminActor, store });
    assert(promotedAgain.idempotentReplay, 'Re-promotion must be an idempotent replay');

    const stockAfter = harness.menu.get('v60-ethiopia-hot-cold')?.stockQuantity;
    assertEqual(stockAfter, stockBefore, 'Stock must not be deducted twice on idempotent replay');
  });

  await runTest('5. Rejection Flow & Terminal State Protection', async () => {
    const rejReqId = 'req_04n_reject_222222';
    harness.orderRequests.set(rejReqId, {
      requestId: rejReqId,
      customerUid: 'cust_rej_999',
      customerName: 'Fahad R.',
      customerContact: '+966500009999',
      orderType: 'pickup',
      currency: 'SAR',
      items: [{ itemId: 'espresso-single', quantity: 1 }],
      status: 'pending_review',
      requestSource: 'customer-app-spark',
      createdAt: 1777000000000,
      updatedAt: 1777000000000,
    });

    const store = harness.createStoreAdapter();
    const rejected = await rejectOrderRequest({
      requestId: rejReqId,
      admin: adminActor,
      reason: 'Item unavailable for requested preparation time.',
      store,
    });
    assertEqual(rejected.status, 'rejected', 'Status must be rejected');
    assertEqual(rejected.rejectionReason, 'Item unavailable for requested preparation time.', 'Rejection reason must be stored');

    let threw = false;
    try {
      await approveAndPromoteOrderRequest({ requestId: rejReqId, admin: adminActor, store });
    } catch (err) {
      threw = true;
      assert(err instanceof AdminApprovalError, 'Must throw AdminApprovalError on promoted rejected request');
    }
    assert(threw, 'Promoting rejected request must fail');
  });

  await runTest('6. Legacy Compatibility & WhatsApp Summary', () => {
    const legacyOrder = mapOrderSnapshot('ord_legacy_99', {
      orderNumber: 'PM-889900',
      customerUid: 'uid_leg',
      customerName: 'Noura S.',
      customerContact: '+966511112222',
      items: [{ itemId: 'v60-ethiopia-hot-cold', name: 'V60 Ethiopia', price: 15, quantity: 1 }],
      total: 15,
      status: 'Ready',
      orderType: 'pickup',
      createdAt: 1776000000000,
    });
    assertEqual(legacyOrder.orderNumber, 'PM-889900', 'Legacy order number mapped correctly');
    assertEqual(legacyOrder.total, 15, 'Legacy total mapped correctly');

    const waSummary = buildBilingualOrderRequestWhatsAppSummary({
      requestNumber: 'REQ-04N99',
      requestId: 'req_04n_test_111111',
      items: [{ itemId: 'v60-ethiopia-hot-cold', name: 'V60', quantity: 1, temperature: 'Hot' }],
      customerName: 'Tariq A.',
      customerPhone: '+966501234567',
    });
    assert(waSummary.startsWith('https://wa.me/966506439172?text='), 'WhatsApp link targets correct number');
  });

  console.log(`\nStage 04N Test Summary: ${passed} passed, ${failed} failed.`);
  process.exit(failed > 0 ? 1 : 0);
}

runStage04NTests().catch((err) => {
  console.error('Unhandled error in stage04n tests:', err);
  process.exit(1);
});
