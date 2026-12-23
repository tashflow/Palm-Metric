import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  approveAndPromoteOrderRequest as customerApproveAndPromote,
  startOrderRequestReview as customerStartReview,
  verifyOrderRequestPricing as customerVerifyPricing,
  type AdminOrderRequestStoreAdapter,
  type AdminOrderRequestTransactionAdapter,
} from '../src/lib/adminOrderRequests';
import { type AdminActor as CustomerAdminActor } from '../src/lib/adminAuth';
import { calculateAuthoritativeOrderRequestPricing } from '../src/lib/authoritativePricing';
import {
  mapOrderRequestSnapshot,
  mapOrderSnapshot,
  normalizeOrderRequestStatus,
  submitCustomerOrderRequest,
  type OrderRequestPersistenceAdapter,
} from '../src/lib/firestoreSync';
import {
  buildBilingualOrderRequestWhatsAppSummary,
  buildBilingualWhatsAppSummary,
} from '../src/lib/whatsapp';
import {
  ORDER_REQUEST_STATUSES,
  type CoffeeOptionsSettings,
  type PricingConfigSettings,
  type ProductCustomizationConfig,
} from '../src/types';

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

const ADMIN_ALLOWLIST_UIDS = new Set([
  '39H76y4E55g5yX2uY0lE5bQ3a393',
  'X7q3Z6aJ1iQ5eP9vK3nL2rM8tY12',
]);
const ADMIN_ALLOWLIST_EMAILS = new Set([
  'palmmetric1@gmail.com',
  'palm.metric@gmail.com',
  'admin@palmmetric.com',
  'tashflow1@gmail.com',
]);

interface AuthSession {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  isAnonymous?: boolean;
}

interface AdminModules {
  approveAndPromoteOrderRequest: (params: any) => Promise<any>;
  normalizeOrderRequest: (id: string, raw: Record<string, unknown>) => any;
  rejectOrderRequest: (params: any) => Promise<any>;
  startOrderRequestReview: (params: any) => Promise<any>;
  verifyOrderRequest: (params: any) => Promise<any>;
}

async function loadAdminModules(adminRoot: string): Promise<AdminModules> {
  const modPath = path.join(adminRoot, 'src/lib/orderRequests.ts');
  const mod = await import(pathToFileURL(modPath).href);
  return {
    approveAndPromoteOrderRequest: mod.approveAndPromoteOrderRequest,
    normalizeOrderRequest: mod.normalizeOrderRequest,
    rejectOrderRequest: mod.rejectOrderRequest,
    startOrderRequestReview: mod.startOrderRequestReview,
    verifyOrderRequest: mod.verifyOrderRequest,
  };
}

/**
 * Shared in-memory Firestore + Spark Security Rule Simulator enforcing
 * exact Stage 04N.2.4 firestore.spark.rules invariants for BOTH Customer & Admin apps.
 */
class CrossAppSparkHarness {
  orderRequests = new Map<string, Record<string, unknown>>();
  auditLogs = new Map<string, Map<string, Record<string, unknown>>>();
  orders = new Map<string, Record<string, unknown>>();
  orderNumbers = new Map<string, Record<string, unknown>>();
  menu = new Map<string, Record<string, unknown>>();
  customizations = new Map<string, ProductCustomizationConfig>();
  coffeeOptions: CoffeeOptionsSettings = {
    milkSelectionEnabled: true,
    coconutMilkExtraPrice: 3,
    hotColdSelectionEnabled: true,
  };
  pricingConfig: PricingConfigSettings | null = null;
  private txMutex: Promise<void> = Promise.resolve();
  private clockMs = 1778000000000;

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
      allowTemperature: true,
      imageUrl: 'https://example.com/v60.jpg',
    });
    this.menu.set('espresso-single', {
      id: 'espresso-single',
      name: 'Espresso',
      nameEn: 'Espresso',
      nameAr: 'إسبريسو',
      category: 'Espresso',
      price: 10,
      inStock: true,
      stockQuantity: 3,
      imageUrl: 'https://example.com/esp.jpg',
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
      imageUrl: 'https://example.com/cb.jpg',
    });
    this.menu.set('cookie-classic', {
      id: 'cookie-classic',
      name: 'Classic Cookie',
      nameEn: 'Classic Cookie',
      nameAr: 'كوكيز كلاسيك',
      category: 'Food',
      price: 8,
      inStock: true,
      imageUrl: 'https://example.com/cookie.jpg',
    });
  }

  private isVerifiedAdmin(session: AuthSession): boolean {
    if (!session || !session.uid || session.isAnonymous) return false;
    if (ADMIN_ALLOWLIST_UIDS.has(session.uid)) return true;
    return (
      session.emailVerified === true &&
      typeof session.email === 'string' &&
      ADMIN_ALLOWLIST_EMAILS.has(session.email.trim().toLowerCase())
    );
  }

  validateSparkRequestCreate(
    requestId: string,
    data: Record<string, unknown>,
    session: AuthSession,
  ): void {
    assert(/^[a-zA-Z0-9_-]{8,128}$/.test(requestId), `Invalid requestId: ${requestId}`);
    assert(Boolean(session?.uid), 'Customer auth UID required');
    assertEqual(data.customerUid, session.uid, 'customerUid must match auth.uid');
    assertEqual(data.status, 'pending_review', 'Customer create status must be pending_review');
    assertEqual(data.orderType, 'pickup', 'orderType must be pickup');
    assertEqual(data.currency, 'SAR', 'currency must be SAR');
    assert(
      typeof data.requestReference === 'string' &&
        /^REQ-[a-zA-Z0-9_-]{1,28}$/.test(data.requestReference),
      'Valid REQ- requestReference required on create',
    );
    const forbiddenFields = [
      'total',
      'totalBill',
      'subtotal',
      'verifiedTotalSar',
      'verifiedPricing',
      'pricingVersion',
      'approvedOrderId',
      'orderNumber',
      'price',
      'unitPrice',
      'basePrice',
      'customizationTotal',
    ];
    for (const k of forbiddenFields) {
      assert(!(k in data), `Forbidden client financial/admin key "${k}" present on create`);
    }
    const items = data.items as Array<Record<string, unknown>>;
    assert(Array.isArray(items) && items.length >= 1 && items.length <= 50, 'Items 1..50 required');
    for (const item of items) {
      assert(!('price' in item) && !('unitPrice' in item), 'Item must omit client prices');
      assert(
        typeof item.quantity === 'number' &&
          Number.isInteger(item.quantity) &&
          item.quantity >= 1 &&
          item.quantity <= 99,
        `Item quantity must be int 1..99 (got ${item.quantity})`,
      );
    }
  }

  validateSparkRequestUpdate(
    requestId: string,
    existing: Record<string, unknown>,
    incoming: Record<string, unknown>,
    session: AuthSession,
  ): void {
    assert(this.isVerifiedAdmin(session), 'Only verified admin can update /orderRequests');
    assertEqual(incoming.requestId, existing.requestId ?? requestId, 'requestId immutable');
    assertEqual(incoming.customerUid, existing.customerUid, 'customerUid immutable');
    assertEqual(incoming.orderType, existing.orderType, 'orderType immutable');
    assertEqual(incoming.currency, existing.currency, 'currency immutable');
    if ('requestReference' in existing) {
      assertEqual(incoming.requestReference, existing.requestReference, 'requestReference immutable');
    }
    if ('pickupWindow' in existing) {
      assertEqual(incoming.pickupWindow, existing.pickupWindow, 'pickupWindow immutable');
    }
    assert(
      JSON.stringify(incoming.items) === JSON.stringify(existing.items),
      'items array immutable after submission',
    );
  }

  validateSparkAuditCreate(
    pathRequestId: string,
    auditId: string,
    incoming: Record<string, unknown>,
    session: AuthSession,
    stagedOrderRequests: Map<string, Record<string, unknown>>,
  ): void {
    assert(this.isVerifiedAdmin(session), 'Only verified admin can write audit logs');
    assert(/^[a-zA-Z0-9_-]{8,128}$/.test(auditId), `Invalid auditId: ${auditId}`);
    const reqExists =
      this.orderRequests.has(pathRequestId) || stagedOrderRequests.has(pathRequestId);
    assert(reqExists, `Master Gate failed: /orderRequests/${pathRequestId} does not exist`);
    assertEqual(incoming.requestId, pathRequestId, 'Audit log requestId must match path parameter');
    const actorUid =
      typeof incoming.adminUid === 'string'
        ? incoming.adminUid
        : typeof incoming.actorUid === 'string'
        ? incoming.actorUid
        : '';
    assertEqual(actorUid, session.uid, 'Audit actor UID must equal caller UID');
    if (typeof incoming.adminUid === 'string' && typeof incoming.actorUid === 'string') {
      assertEqual(incoming.adminUid, incoming.actorUid, 'adminUid and actorUid must match');
    }
    const allowedActions = new Set([
      'submitted',
      'start_review',
      'verify_request',
      'price_verification',
      'approve_and_promote',
      'order_promotion',
      'reject_request',
      'duplicate_approval_blocked',
      'verification_blocked',
      'verify',
      'price_verified',
      'approve',
      'order_promoted',
      'reject',
    ]);
    assert(
      typeof incoming.action === 'string' && allowedActions.has(incoming.action),
      `Unsupported Spark audit action: ${String(incoming.action)}`,
    );
    if ('requestReference' in incoming && incoming.requestReference !== undefined) {
      assert(
        typeof incoming.requestReference === 'string' &&
          /^REQ-[a-zA-Z0-9_-]+$/.test(incoming.requestReference) &&
          incoming.requestReference.length >= 5 &&
          incoming.requestReference.length <= 32,
        `Invalid requestReference in audit log: ${String(incoming.requestReference)}`,
      );
    }
  }

  validateSparkOrderCreate(
    orderId: string,
    incoming: Record<string, unknown>,
    session: AuthSession,
  ): void {
    assert(this.isVerifiedAdmin(session), 'Only verified admin can create /orders');
    assert(/^[a-zA-Z0-9_-]{6,128}$/.test(orderId), `Invalid orderId: ${orderId}`);
    assertEqual(incoming.orderType, 'pickup', 'Order must be pickup');
    assertEqual(incoming.currency, 'SAR', 'Order must be SAR');
    assertEqual(incoming.paymentMethod, 'pay_on_pickup', 'Order must be pay_on_pickup');
    assertEqual(incoming.paymentStatus, 'unpaid', 'Order must be unpaid');
    assert(
      typeof incoming.sourceRequestId === 'string' && incoming.sourceRequestId.length >= 8,
      'Order must carry sourceRequestId',
    );
  }

  createCustomerPersistenceAdapter(session: AuthSession): OrderRequestPersistenceAdapter {
    return {
      ensureSession: async () => {
        if (!session.uid) throw new Error('AUTH_REQUIRED');
        return { user: { uid: session.uid } };
      },
      getExistingRequest: async (requestId) => {
        const doc = this.orderRequests.get(requestId);
        return doc ? structuredClone(doc) : null;
      },
      createRequestDoc: async (requestId, payload) => {
        if (this.orderRequests.has(requestId)) {
          const err: any = new Error('Document already exists');
          err.code = 'already-exists';
          throw err;
        }
        const clone = structuredClone(payload);
        this.validateSparkRequestCreate(requestId, clone, session);
        this.orderRequests.set(requestId, clone);
      },
      serverTimestampValue: () => ++this.clockMs,
    };
  }

  createAdminRepoStore(
    session: AuthSession,
    normalizeOrderRequest: (id: string, raw: Record<string, unknown>) => any,
  ) {
    return {
      runTransaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => {
        const release = await this.acquireMutex();
        try {
          const stagedReqPatches = new Map<string, Record<string, unknown>>();
          const stagedOrders = new Map<string, Record<string, unknown>>();
          const stagedOrderNumbers = new Map<string, Record<string, unknown>>();
          const stagedMenuPatches = new Map<string, Record<string, unknown>>();
          const stagedAudits: Array<{ reqId: string; id: string; doc: Record<string, unknown> }> = [];
          const tsNow = ++this.clockMs;
          const nowIso = new Date(tsNow).toISOString();

          const ctx = {
            getOrderRequest: async (requestId: string) => {
              const raw = this.orderRequests.get(requestId);
              return raw ? normalizeOrderRequest(requestId, structuredClone(raw)) : null;
            },
            getOrder: async (orderId: string) => {
              const raw = this.orders.get(orderId);
              return raw ? { id: orderId, ...structuredClone(raw) } : null;
            },
            getCatalogContext: async (itemIds: string[]) => {
              const menuById = new Map<string, any>();
              const customizationsByProductId = new Map<string, any>();
              for (const id of itemIds) {
                const m = this.menu.get(id);
                if (m) menuById.set(id, { id, ...structuredClone(m) });
                const c = this.customizations.get(id);
                if (c) customizationsByProductId.set(id, structuredClone(c));
              }
              return {
                menuById,
                customizationsByProductId,
                coffeeOptions: structuredClone(this.coffeeOptions),
                pricingConfig: this.pricingConfig ? structuredClone(this.pricingConfig) : null,
              };
            },
            getOrderNumberClaim: async (orderNumber: string) => {
              const raw = this.orderNumbers.get(orderNumber);
              return raw ? structuredClone(raw) : null;
            },
            setOrderNumberClaim: (orderNumber: string, claimDoc: Record<string, unknown>) => {
              if (this.orderNumbers.has(orderNumber) || stagedOrderNumbers.has(orderNumber)) {
                throw new Error(`OrderNumber ${orderNumber} already claimed`);
              }
              stagedOrderNumbers.set(orderNumber, structuredClone(claimDoc));
            },
            updateMenuDoc: (itemId: string, patch: Record<string, unknown>) => {
              const current = this.menu.get(itemId);
              if (!current) throw new Error(`Menu item ${itemId} missing`);
              assert(
                patch !== null && typeof patch === 'object' && !Array.isArray(patch),
                `updateMenuDoc patch must be a plain object for ${itemId}`,
              );
              const base = stagedMenuPatches.get(itemId) ?? current;
              const next = { ...structuredClone(base), ...structuredClone(patch) };
              if (next.stockQuantity !== undefined) {
                assert(
                  typeof next.stockQuantity === 'number' &&
                    Number.isFinite(next.stockQuantity) &&
                    Number.isSafeInteger(next.stockQuantity) &&
                    next.stockQuantity >= 0,
                  `Negative or invalid stockQuantity blocked for ${itemId}`,
                );
              }
              if (next.stockCount !== undefined) {
                assert(
                  typeof next.stockCount === 'number' &&
                    Number.isFinite(next.stockCount) &&
                    Number.isSafeInteger(next.stockCount) &&
                    next.stockCount >= 0,
                  `Negative or invalid stockCount blocked for ${itemId}`,
                );
              }
              stagedMenuPatches.set(itemId, next);
            },
            updateOrderRequest: (requestId: string, patch: Record<string, unknown>) => {
              const existing = this.orderRequests.get(requestId);
              if (!existing) throw new Error(`Request ${requestId} missing`);
              const merged = { ...structuredClone(existing), ...structuredClone(patch) };
              this.validateSparkRequestUpdate(requestId, existing, merged, session);
              stagedReqPatches.set(requestId, merged);
            },
            setOrder: (orderId: string, orderData: Record<string, unknown>) => {
              const clone = structuredClone(orderData);
              this.validateSparkOrderCreate(orderId, clone, session);
              stagedOrders.set(orderId, clone);
            },
            addAuditLog: (requestId: string, entry: any) => {
              const sparkAction =
                entry.action === 'verify'
                  ? 'verify_request'
                  : entry.action === 'price_verified'
                  ? 'price_verification'
                  : entry.action === 'approve'
                  ? 'approve_and_promote'
                  : entry.action === 'order_promoted'
                  ? 'order_promotion'
                  : entry.action === 'reject'
                  ? 'reject_request'
                  : entry.action === 'blocked_duplicate'
                  ? 'duplicate_approval_blocked'
                  : entry.action === 'blocked_stock'
                  ? 'verification_blocked'
                  : entry.action;
              const validRef =
                typeof entry.requestReference === 'string' &&
                /^REQ-[a-zA-Z0-9_-]{1,28}$/.test(entry.requestReference.trim())
                  ? entry.requestReference.trim()
                  : undefined;
              const docData: Record<string, unknown> = {
                requestId,
                ...(validRef ? { requestReference: validRef } : {}),
                action: sparkAction,
                adminUid: entry.actorUid,
                ...(entry.actorEmail ? { adminEmail: entry.actorEmail } : {}),
                ...(entry.fromStatus ? { previousStatus: entry.fromStatus } : {}),
                ...(entry.toStatus ? { newStatus: entry.toStatus } : {}),
                ...(entry.approvedOrderId ? { approvedOrderId: entry.approvedOrderId } : {}),
                ...(entry.approvedOrderNumber ? { approvedOrderNumber: entry.approvedOrderNumber } : {}),
                ...(typeof entry.verifiedTotalSar === 'number'
                  ? { verifiedTotalSar: entry.verifiedTotalSar }
                  : {}),
                ...(entry.rejectionReason ? { reason: entry.rejectionReason } : {}),
                ...(entry.note ? { details: entry.note } : {}),
                createdAt: tsNow,
              };
              stagedAudits.push({ reqId: requestId, id: entry.id, doc: docData });
            },
            serverTimestamp: () => tsNow,
            nowIso: () => nowIso,
          };

          const result = await fn(ctx);

          for (const a of stagedAudits) {
            this.validateSparkAuditCreate(a.reqId, a.id, a.doc, session, stagedReqPatches);
          }

          for (const [k, v] of stagedReqPatches.entries()) this.orderRequests.set(k, v);
          for (const [k, v] of stagedOrders.entries()) this.orders.set(k, v);
          for (const [k, v] of stagedOrderNumbers.entries()) this.orderNumbers.set(k, v);
          for (const [k, v] of stagedMenuPatches.entries()) this.menu.set(k, v);
          for (const a of stagedAudits) {
            if (!this.auditLogs.has(a.reqId)) this.auditLogs.set(a.reqId, new Map());
            this.auditLogs.get(a.reqId)!.set(a.id, a.doc);
          }

          return result;
        } finally {
          release();
        }
      },
    };
  }

  createCustomerAdminStore(session: AuthSession): AdminOrderRequestStoreAdapter {
    return {
      runTransaction: async <T>(
        fn: (tx: AdminOrderRequestTransactionAdapter) => Promise<T>,
      ): Promise<T> => {
        const release = await this.acquireMutex();
        try {
          const stagedReqUpdates = new Map<string, Record<string, unknown>>();
          const stagedOrders = new Map<string, Record<string, unknown>>();
          const stagedAudits: Array<{ reqId: string; id: string; doc: Record<string, unknown> }> = [];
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
              return raw ? (structuredClone(raw) as any) : null;
            },
            getCustomizationDoc: async (itemId) => {
              const raw = this.customizations.get(itemId);
              return raw ? structuredClone(raw) : null;
            },
            getCoffeeOptions: async () => structuredClone(this.coffeeOptions),
            getPricingConfig: async () =>
              this.pricingConfig ? structuredClone(this.pricingConfig) : null,
            getOrderNumberClaim: async (orderNum) => {
              const raw = this.orderNumbers.get(orderNum);
              return raw ? structuredClone(raw) : null;
            },
            updateOrderRequest: (reqId, fullDoc) => {
              const existing = this.orderRequests.get(reqId);
              assert(existing !== undefined, `Missing existing request ${reqId}`);
              const clone = structuredClone(fullDoc);
              this.validateSparkRequestUpdate(reqId, existing!, clone, session);
              stagedReqUpdates.set(reqId, clone);
            },
            setOrder: (ordId, docData) => {
              const clone = structuredClone(docData);
              this.validateSparkOrderCreate(ordId, clone, session);
              stagedOrders.set(ordId, clone);
            },
            setAuditLog: (auditId, auditDoc) => {
              const reqId = String(auditDoc.requestId || '');
              stagedAudits.push({ reqId, id: auditId, doc: structuredClone(auditDoc) });
            },
            updateMenuDoc: (itemId, fullMenuDoc) => {
              const clone = structuredClone(fullMenuDoc);
              if (typeof clone.stockQuantity === 'number') {
                assert(clone.stockQuantity >= 0, `Negative stock blocked on ${itemId}`);
              }
              stagedMenuUpdates.set(itemId, clone);
            },
            setOrderNumberClaim: (orderNum, claimDoc) => {
              if (this.orderNumbers.has(orderNum) || stagedOrderNumbers.has(orderNum)) {
                throw new Error(`OrderNumber ${orderNum} already claimed`);
              }
              stagedOrderNumbers.set(orderNum, structuredClone(claimDoc));
            },
            serverTimestamp: () => tsNow,
            nowMs: () => tsNow,
          };

          const result = await fn(txAdapter);

          for (const a of stagedAudits) {
            this.validateSparkAuditCreate(a.reqId, a.id, a.doc, session, stagedReqUpdates);
          }

          for (const [k, v] of stagedReqUpdates.entries()) this.orderRequests.set(k, v);
          for (const [k, v] of stagedOrders.entries()) this.orders.set(k, v);
          for (const [k, v] of stagedMenuUpdates.entries()) this.menu.set(k, v);
          for (const [k, v] of stagedOrderNumbers.entries()) this.orderNumbers.set(k, v);
          for (const a of stagedAudits) {
            if (!this.auditLogs.has(a.reqId)) this.auditLogs.set(a.reqId, new Map());
            this.auditLogs.get(a.reqId)!.set(a.id, a.doc);
          }

          return result;
        } finally {
          release();
        }
      },
    };
  }

  private async acquireMutex(): Promise<() => void> {
    let releaseFn!: () => void;
    const next = new Promise<void>((res) => {
      releaseFn = res;
    });
    const prev = this.txMutex;
    this.txMutex = prev.then(() => next);
    await prev;
    return releaseFn;
  }
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

async function main() {
  console.log('Running Stage 04N.2.4 Cross-App Integration Verification Suite...');

  const customerRoot = process.cwd();
  const adminRoot =
    process.env.PALM_ADMIN_DIR ||
    path.resolve(customerRoot, 'scripts/fixtures/stage04o39_admin');
  const adminMods = await loadAdminModules(adminRoot);

  const adminSession: AuthSession = {
    uid: '39H76y4E55g5yX2uY0lE5bQ3a393',
    email: 'palmmetric1@gmail.com',
    emailVerified: true,
    isAnonymous: false,
  };
  const adminRepoActor = {
    uid: adminSession.uid,
    email: adminSession.email,
    emailVerified: true,
    isAnonymous: false,
    providerId: 'google.com',
  };
  const customerAdminActor: CustomerAdminActor = {
    uid: adminSession.uid,
    email: adminSession.email,
    emailVerified: true,
    isAnonymous: false,
    providerId: 'google.com',
  };

  await runTest('1. Canonical Unified Rules, Blueprint, Admin Fixture Integrity & Archived Legacy Parity', () => {
    const candidateRulesPath = path.join(customerRoot, 'firestore.unified.candidate.rules');
    assert(fs.existsSync(candidateRulesPath), 'firestore.unified.candidate.rules must exist');
    const candidateSha = sha256File(candidateRulesPath);
    assertEqual(
      candidateSha,
      '22d552d4a5d7775f845ebb2c2eeffcccc58e18493ea93c6b9177b02534d57ac9',
      'firestore.unified.candidate.rules SHA-256 must match canonical baseline',
    );

    const unifiedBpPath = path.join(customerRoot, 'firebase-blueprint.unified.json');
    assert(fs.existsSync(unifiedBpPath), 'firebase-blueprint.unified.json must exist');
    const unifiedBp = JSON.parse(fs.readFileSync(unifiedBpPath, 'utf8')) as {
      canonicalRules?: { sha256?: string; matchBlockCount?: number };
      discrepancies?: Array<{ path?: string; status?: string }>;
      sharedContracts?: {
        orderRequestStatus?: { canonicalValues?: string[]; failClosedFallback?: string };
        officialOrderStatus?: { values?: string[] };
      };
      firestore?: Record<string, unknown>;
    };
    assertEqual(
      unifiedBp.canonicalRules?.sha256,
      candidateSha,
      'Unified blueprint must reference canonical Candidate Rules SHA-256',
    );
    const expectedPaths = [
      '/menu/{itemId}',
      '/categories/{categoryId}',
      '/settings/{settingId}',
      '/billboards/{billboardId}',
      '/productCustomizations/{productId}',
      '/orderRequests/{requestId}',
      '/orderRequests/{requestId}/auditLogs/{logId}',
      '/orderRequestAuditLogs/{auditId}',
      '/orders/{orderId}',
      '/orders/{orderId}/auditLogs/{logId}',
      '/orderNumbers/{orderNumber}',
      '/admins/{adminUid}',
      '/mediaAssets/{assetId}',
      '/mediaAssets/{assetId}/chunks/{chunkId}',
      '/reports/{reportId}',
      '/fcmTokens/{tokenId}',
      '/idempotencyKeys/{keyId}',
      '/inventoryReconciliations/{orderId}',
    ];
    for (const p of expectedPaths) {
      assert(Boolean(unifiedBp.firestore && unifiedBp.firestore[p]), `Unified blueprint must document ${p}`);
    }
    assert(
      !unifiedBp.firestore?.['/users/{uid}'],
      'Unified blueprint must NOT invent /users/{uid} rule absent from Candidate Rules',
    );
    assert(
      Boolean(
        unifiedBp.discrepancies?.some(
          (d) => d.path === '/users/{uid}' && d.status === 'absent_default_denied',
        ),
      ),
      'Unified blueprint must explicitly document /users/{uid} as absent/default-denied',
    );
    assertEqual(
      JSON.stringify(unifiedBp.sharedContracts?.orderRequestStatus?.canonicalValues),
      JSON.stringify(['pending_review', 'reviewing', 'verified', 'rejected', 'order_created']),
      'Unified blueprint canonical OrderRequestStatus must match 5-state contract',
    );
    assertEqual(
      unifiedBp.sharedContracts?.orderRequestStatus?.failClosedFallback,
      'unknown',
      'Unified blueprint must document fail-closed unknown fallback',
    );
    assert(
      Boolean(unifiedBp.sharedContracts?.officialOrderStatus?.values?.includes('Cancelled')),
      'Unified blueprint must preserve official /orders Cancelled lifecycle',
    );

    // Stage 04O.44B exact Admin fixture verification
    assertEqual(
      sha256File(path.join(adminRoot, 'src/lib/orderRequests.ts')),
      '1eb15fa6651f0c4a34c4c13d32499eeacc0116fbe0a76746a367d5b39c681e1a',
      'Admin fixture orderRequests.ts must match Stage 04O.44B SHA-256',
    );
    assertEqual(
      sha256File(path.join(adminRoot, 'src/types/index.ts')),
      '9a8896c4c0e3fd99f56e9866777a9179386abb031da85f47b1fa331d890799e3',
      'Admin fixture types/index.ts must match Stage 04O.44B SHA-256',
    );

    // Customer & Admin 5-state + unknown contract conformance
    assertEqual(
      JSON.stringify(ORDER_REQUEST_STATUSES),
      JSON.stringify(['pending_review', 'reviewing', 'verified', 'rejected', 'order_created']),
      'Customer ORDER_REQUEST_STATUSES must match canonical 5 states',
    );
    const sampleBase = {
      requestId: 'req_contract_parity_01',
      requestReference: 'REQ-PARITY1',
      customerUid: 'cust_parity',
      customerName: 'Parity Test',
      customerContact: '+966500000000',
      orderType: 'pickup',
      currency: 'SAR',
      items: [{ itemId: 'v60-ethiopia-hot-cold', quantity: 1 }],
      createdAt: 1776000000000,
    };
    const cases: Array<[unknown, string]> = [
      ['pending_review', 'pending_review'],
      ['pending', 'pending_review'],
      ['submitted', 'pending_review'],
      ['reviewing', 'reviewing'],
      ['under_review', 'reviewing'],
      ['in_review', 'reviewing'],
      ['verified', 'verified'],
      ['price_verified', 'verified'],
      ['rejected', 'rejected'],
      ['declined', 'rejected'],
      ['cancelled', 'rejected'],
      ['canceled', 'rejected'],
      ['order_created', 'order_created'],
      ['approved', 'order_created'],
      ['promoted', 'order_created'],
      ['bogus_legacy_status', 'unknown'],
      ['', 'unknown'],
      [undefined, 'unknown'],
      [null, 'unknown'],
      [42, 'unknown'],
    ];
    for (const [input, expected] of cases) {
      assertEqual(
        normalizeOrderRequestStatus(input),
        expected,
        `Customer normalizeOrderRequestStatus(${String(input)}) === ${expected}`,
      );
      assertEqual(
        adminMods.normalizeOrderRequest('req_contract_parity_01', { ...sampleBase, status: input }).status,
        expected,
        `Admin normalizeOrderRequest(${String(input)}) === ${expected}`,
      );
    }

    // Legacy archived files must remain untouched and separate
    const custProd = sha256File(path.join(customerRoot, 'firestore.rules'));
    assertEqual(
      custProd,
      'ae299eca53afd201328c7480e702619d534e8c41cdfd83e3e5a6a46b2baa260d',
      'Legacy Production firestore.rules must remain untouched',
    );
    assert(custProd !== candidateSha, 'Production firestore.rules must remain separate from Candidate Rules');
    assertEqual(
      sha256File(path.join(customerRoot, 'firestore.spark.rules')),
      '1174bdf179fefaaefd8469b6196644358002dc0d93bb81a93dc0ff8b8a9871c6',
      'Archived Customer firestore.spark.rules must remain untouched',
    );
    assertEqual(
      sha256File(path.join(customerRoot, 'firebase-blueprint.json')),
      '5a6778ca3984f2d374ff67a5e10f12c9cc745fe5906704503f165c0e6fb0d8c9',
      'Archived Customer firebase-blueprint.json must remain untouched',
    );
    assertEqual(
      sha256File(path.join(adminRoot, 'firestore.spark.rules')),
      'b43c958c771bfa3f31f096ad47259670b15e8b5737dbfd6f5a789f269e3ed426',
      'Archived Admin firestore.spark.rules fixture must remain untouched',
    );
    assertEqual(
      sha256File(path.join(adminRoot, 'firebase-blueprint.json')),
      'a5cddfc7eb911b41f649eb4fd4cf2cdd1bdc3161baef1c8dc8cdb4f38f2c5fbb',
      'Archived Admin firebase-blueprint.json fixture must remain untouched',
    );
  });

  await runTest('2. 12-Step Happy Path: Customer Submits Zero-Price Request -> Admin App Reviews/Verifies/Promotes -> Customer Reads Promoted Order', async () => {
    const harness = new CrossAppSparkHarness();
    harness.seedCatalog();
    const custSession: AuthSession = { uid: 'cust_cross_happy_01', isAnonymous: true };

    const submitted = await submitCustomerOrderRequest(
      {
        requestId: 'req_cross_happy_001',
        orderType: 'pickup',
        pickupWindow: '15-20 mins',
        customerName: 'Noura Al-Qahtani',
        customerPhone: '+966501112233',
        orderNote: 'Extra hot please',
        items: [
          { itemId: 'v60-ethiopia-hot-cold', quantity: 2, temperature: 'Hot', milkOption: 'coconut' },
          { itemId: 'cookie-classic', quantity: 1 },
        ],
        lang: 'en',
      },
      harness.createCustomerPersistenceAdapter(custSession),
    );
    assertEqual(submitted.status, 'pending_review', 'Initial status pending_review');
    assert(
      typeof submitted.requestReference === 'string' &&
        /^REQ-[a-zA-Z0-9_-]+$/.test(submitted.requestReference),
      'Customer emits REQ- reference',
    );

    const rawStoredReq = harness.orderRequests.get('req_cross_happy_001')!;
    const waReqUrl = buildBilingualOrderRequestWhatsAppSummary({
      requestNumber: submitted.requestReference || submitted.requestNumber,
      requestId: submitted.requestId,
      items: [
        { itemId: 'v60-ethiopia-hot-cold', name: 'Ethiopia Hot / Cold', quantity: 2, temperature: 'Hot', milkOption: 'coconut' },
        { itemId: 'cookie-classic', name: 'Classic Cookie', quantity: 1 },
      ],
      customerName: 'Noura Al-Qahtani',
      customerPhone: '+966501112233',
    });
    assert(waReqUrl.startsWith('https://wa.me/966506439172?text='), 'Request WhatsApp targets 966506439172');

    const adminNormalized = adminMods.normalizeOrderRequest('req_cross_happy_001', rawStoredReq);
    assertEqual(adminNormalized.requestReference, submitted.requestReference, 'Admin reads Customer requestReference');
    assertEqual(adminNormalized.pickupWindow, '15-20 mins', 'Admin reads Customer pickupWindow');
    assertEqual(adminNormalized.status, 'pending_review', 'Admin reads pending_review');

    const adminStore = harness.createAdminRepoStore(adminSession, adminMods.normalizeOrderRequest);
    const inReview = await adminMods.startOrderRequestReview({
      store: adminStore,
      requestId: 'req_cross_happy_001',
      actor: adminRepoActor,
      note: 'Reviewing pickup order',
    });
    assertEqual(inReview.status, 'reviewing', 'Admin moves status to reviewing');

    const verified = await adminMods.verifyOrderRequest({
      store: adminStore,
      requestId: 'req_cross_happy_001',
      actor: adminRepoActor,
    });
    assertEqual(verified.verification.breakdown.totalSar, 44, 'Admin halala calculation equals 44 SAR');

    const custPricing = calculateAuthoritativeOrderRequestPricing(
      mapOrderRequestSnapshot('req_cross_happy_001', harness.orderRequests.get('req_cross_happy_001')!),
      {
        getMenuDoc: (id) => (harness.menu.get(id) ? { id, ...(harness.menu.get(id) as any) } : null),
        getCustomizationDoc: (id) => harness.customizations.get(id) ?? null,
        coffeeOptions: harness.coffeeOptions,
        pricingConfig: harness.pricingConfig,
      },
      customerAdminActor,
      1778000005000,
    );
    assertEqual(custPricing.totalBillSar, verified.verification.breakdown.totalSar, 'Customer & Admin SAR totals match');
    assertEqual(custPricing.totalHalalas, verified.verification.breakdown.totalHalalas, 'Customer & Admin halalas match');

    const promoted = await adminMods.approveAndPromoteOrderRequest({
      store: adminStore,
      requestId: 'req_cross_happy_001',
      actor: adminRepoActor,
      note: 'Approved for pickup',
    });
    assert(!promoted.idempotentReplay, 'First promotion is fresh');
    assertEqual(promoted.request.status, 'order_created', 'Request transitions to order_created');
    assert(promoted.order.orderNumber.startsWith('PM-'), 'Official PM- order number issued');
    assertEqual(promoted.order.sourceRequestId, 'req_cross_happy_001', 'Promoted order links sourceRequestId');
    assertEqual(promoted.order.requestReference, submitted.requestReference, 'Promoted order carries requestReference');
    assertEqual(harness.menu.get('v60-ethiopia-hot-cold')?.stockQuantity, 8, 'V60 stock decremented 10 -> 8');
    assert(harness.orderNumbers.has(promoted.order.orderNumber), 'Order number claimed atomically');

    const nestedAudits = harness.auditLogs.get('req_cross_happy_001');
    assert(nestedAudits !== undefined && nestedAudits.size >= 4, 'Nested /orderRequests/{id}/auditLogs populated');

    const custMappedReq = mapOrderRequestSnapshot(
      'req_cross_happy_001',
      harness.orderRequests.get('req_cross_happy_001')!,
    );
    assertEqual(custMappedReq.status, 'order_created', 'Customer reads order_created');
    assertEqual(custMappedReq.approvedOrderId, promoted.order.id, 'Customer reads approvedOrderId');
    assertEqual(custMappedReq.verifiedPricing?.totalSar, 44, 'Customer reads verifiedPricing.totalSar');
    assertEqual(custMappedReq.verifiedPricing?.totalBillSar, 44, 'Customer reads verifiedPricing.totalBillSar');

    const custMappedOrder = mapOrderSnapshot(
      promoted.order.id,
      harness.orders.get(promoted.order.id)!,
    );
    assertEqual(custMappedOrder.orderNumber, promoted.order.orderNumber, 'Customer reads PM- orderNumber');
    assertEqual(custMappedOrder.total, 44, 'Customer reads official total 44');
    assertEqual(custMappedOrder.requestReference, submitted.requestReference, 'Customer reads requestReference on order');

    const waConfirmed = buildBilingualWhatsAppSummary({
      orderNumber: custMappedOrder.orderNumber || '',
      orderId: custMappedOrder.id,
      orderType: 'pickup',
      items: custMappedOrder.items,
      total: custMappedOrder.total,
      customerName: custMappedOrder.customerName,
      customerPhone: custMappedOrder.customerPhone,
    });
    assert(waConfirmed.startsWith('https://wa.me/966506439172?text='), 'Confirmed WhatsApp link targets 966506439172');
  });

  await runTest('3. Pricing Parity With Active settings/pricing (Discount + Tax) Between Customer & Admin Engines', async () => {
    const harness = new CrossAppSparkHarness();
    harness.seedCatalog();
    harness.pricingConfig = {
      discountEnabled: true,
      discountType: 'percent',
      discountValue: 10,
      discountLabel: 'VIP 10%',
      taxEnabled: true,
      taxRatePercent: 15,
    };

    await submitCustomerOrderRequest(
      {
        requestId: 'req_cross_pricing_002',
        orderType: 'pickup',
        customerName: 'Lama H.',
        customerPhone: '+966502223344',
        items: [{ itemId: 'v60-ethiopia-hot-cold', quantity: 2 }],
      },
      harness.createCustomerPersistenceAdapter({ uid: 'cust_pricing_02' }),
    );

    const adminStore = harness.createAdminRepoStore(adminSession, adminMods.normalizeOrderRequest);
    const verified = await adminMods.verifyOrderRequest({
      store: adminStore,
      requestId: 'req_cross_pricing_002',
      actor: adminRepoActor,
    });

    const custBreakdown = calculateAuthoritativeOrderRequestPricing(
      mapOrderRequestSnapshot('req_cross_pricing_002', harness.orderRequests.get('req_cross_pricing_002')!),
      {
        getMenuDoc: (id) => (harness.menu.get(id) ? { id, ...(harness.menu.get(id) as any) } : null),
        getCustomizationDoc: () => null,
        coffeeOptions: harness.coffeeOptions,
        pricingConfig: harness.pricingConfig,
      },
      customerAdminActor,
      1778000005000,
    );

    assertEqual(custBreakdown.subtotalHalalas, 3000, 'Subtotal is 3000 halalas (30 SAR)');
    assertEqual(custBreakdown.discountHalalas, 300, '10% discount is 300 halalas (3 SAR)');
    assertEqual(custBreakdown.taxHalalas, 405, '15% tax on 27 SAR is 405 halalas (4.05 SAR)');
    assertEqual(custBreakdown.totalHalalas, 3105, 'Final total is 3105 halalas (31.05 SAR)');
    assertEqual(custBreakdown.subtotalHalalas, verified.verification.breakdown.subtotalHalalas, 'Subtotal halalas match');
    assertEqual(custBreakdown.discountHalalas, verified.verification.breakdown.discountHalalas, 'Discount halalas match');
    assertEqual(custBreakdown.taxHalalas, verified.verification.breakdown.taxHalalas, 'Tax halalas match');
    assertEqual(custBreakdown.totalHalalas, verified.verification.breakdown.totalHalalas, 'Total halalas match');
    assertEqual(custBreakdown.totalBillSar, verified.verification.breakdown.totalSar, 'Final SAR with discount/tax matches');
  });

  await runTest('4. Reverse Parity: Customer Admin Module Writes Valid Docs Readable by Admin Repo', async () => {
    const harness = new CrossAppSparkHarness();
    harness.seedCatalog();
    await submitCustomerOrderRequest(
      {
        requestId: 'req_cross_rev_003',
        orderType: 'pickup',
        pickupWindow: '30 mins',
        customerName: 'Salman K.',
        customerPhone: '+966503334455',
        items: [{ itemId: 'espresso-single', quantity: 2 }],
      },
      harness.createCustomerPersistenceAdapter({ uid: 'cust_rev_03' }),
    );

    const custAdminStore = harness.createCustomerAdminStore(adminSession);
    await customerStartReview({ requestId: 'req_cross_rev_003', admin: customerAdminActor, store: custAdminStore });
    await customerVerifyPricing({ requestId: 'req_cross_rev_003', admin: customerAdminActor, store: custAdminStore });
    const promoted = await customerApproveAndPromote({
      requestId: 'req_cross_rev_003',
      admin: customerAdminActor,
      store: custAdminStore,
    });

    const adminReadsReq = adminMods.normalizeOrderRequest(
      'req_cross_rev_003',
      harness.orderRequests.get('req_cross_rev_003')!,
    );
    assertEqual(adminReadsReq.status, 'order_created', 'Admin reads Customer-module promotion status');
    assertEqual(adminReadsReq.approvedOrderId, promoted.orderId, 'Admin reads approvedOrderId');
    assertEqual(harness.menu.get('espresso-single')?.stockQuantity, 1, 'Stock deducted 3 -> 1 cleanly');
  });

  await runTest('5. Negative Case: Concurrent Admin Approval Creates Strictly 1 Order & Deducts Stock Once', async () => {
    const harness = new CrossAppSparkHarness();
    harness.seedCatalog();
    await submitCustomerOrderRequest(
      {
        requestId: 'req_cross_conc_004',
        orderType: 'pickup',
        customerName: 'Reem F.',
        customerPhone: '+966504445566',
        items: [{ itemId: 'espresso-single', quantity: 2 }],
      },
      harness.createCustomerPersistenceAdapter({ uid: 'cust_conc_04' }),
    );

    const adminStore = harness.createAdminRepoStore(adminSession, adminMods.normalizeOrderRequest);
    const [r1, r2] = await Promise.all([
      adminMods.approveAndPromoteOrderRequest({ store: adminStore, requestId: 'req_cross_conc_004', actor: adminRepoActor }),
      adminMods.approveAndPromoteOrderRequest({ store: adminStore, requestId: 'req_cross_conc_004', actor: adminRepoActor }),
    ]);

    assertEqual(r1.order.id, r2.order.id, 'Concurrent approvals resolve to same orderId');
    assertEqual(r1.idempotentReplay || r2.idempotentReplay, true, 'Second concurrent transaction replays idempotently');
    assertEqual(harness.orders.size, 1, 'Strictly 1 /orders document created');
    assertEqual(harness.menu.get('espresso-single')?.stockQuantity, 1, 'Stock deducted strictly once (3 -> 1)');
  });

  await runTest('6. Negative Case: Split-Line Oversell & Out-of-Stock Abort Cleanly With Zero Side Effects', async () => {
    const harness = new CrossAppSparkHarness();
    harness.seedCatalog();
    await submitCustomerOrderRequest(
      {
        requestId: 'req_cross_oversell_005',
        orderType: 'pickup',
        customerName: 'Khalid M.',
        customerPhone: '+966505556677',
        items: [
          { itemId: 'espresso-single', quantity: 2, temperature: 'Hot' },
          { itemId: 'espresso-single', quantity: 2, specialInstructions: 'Extra shot' },
        ],
      },
      harness.createCustomerPersistenceAdapter({ uid: 'cust_over_05' }),
    );

    const adminStore = harness.createAdminRepoStore(adminSession, adminMods.normalizeOrderRequest);
    let threw = false;
    try {
      await adminMods.approveAndPromoteOrderRequest({
        store: adminStore,
        requestId: 'req_cross_oversell_005',
        actor: adminRepoActor,
      });
    } catch {
      threw = true;
    }
    assert(threw, 'Split-line oversell must fail closed');
    assertEqual(harness.orders.size, 0, 'No /orders document created on stock failure');
    assertEqual(harness.menu.get('espresso-single')?.stockQuantity, 3, 'Menu stock unchanged on failure');
  });

  await runTest('7. Negative Case: Spark Rules Reject Tampered Financial Payload, Anonymous/Customer Admin Calls, and Terminal Reversal', async () => {
    const harness = new CrossAppSparkHarness();
    harness.seedCatalog();

    let tamperRejected = false;
    try {
      harness.validateSparkRequestCreate(
        'req_tamper_006',
        {
          requestId: 'req_tamper_006',
          customerUid: 'cust_tamper_06',
          requestReference: 'REQ-TAMPER1',
          status: 'pending_review',
          orderType: 'pickup',
          currency: 'SAR',
          totalBill: 0.01,
          items: [{ itemId: 'v60-ethiopia-hot-cold', quantity: 1 }],
        },
        { uid: 'cust_tamper_06' },
      );
    } catch {
      tamperRejected = true;
    }
    assert(tamperRejected, 'Tampered totalBill on create rejected by Spark rule check');

    await submitCustomerOrderRequest(
      {
        requestId: 'req_sec_007',
        orderType: 'pickup',
        customerName: 'Amal S.',
        customerPhone: '+966506667788',
        items: [{ itemId: 'espresso-single', quantity: 1 }],
      },
      harness.createCustomerPersistenceAdapter({ uid: 'cust_sec_07' }),
    );
    let anonBlocked = false;
    try {
      await adminMods.approveAndPromoteOrderRequest({
        store: harness.createAdminRepoStore({ uid: 'cust_sec_07', isAnonymous: true }, adminMods.normalizeOrderRequest),
        requestId: 'req_sec_007',
        actor: { uid: 'cust_sec_07', isAnonymous: true },
      });
    } catch {
      anonBlocked = true;
    }
    assert(anonBlocked, 'Anonymous actor blocked from Admin promotion');

    const adminStore = harness.createAdminRepoStore(adminSession, adminMods.normalizeOrderRequest);
    await adminMods.rejectOrderRequest({
      store: adminStore,
      requestId: 'req_sec_007',
      actor: adminRepoActor,
      rejectionReason: 'Branch closed early.',
    });
    let reopenBlocked = false;
    try {
      await adminMods.approveAndPromoteOrderRequest({
        store: adminStore,
        requestId: 'req_sec_007',
        actor: adminRepoActor,
      });
    } catch {
      reopenBlocked = true;
    }
    assert(reopenBlocked, 'Rejected request cannot be approved');
  });

  await runTest('8. Canonical Legacy Status Normalization Parity (in_review / under_review -> reviewing)', () => {
    const legacyDoc = {
      requestId: 'req_legacy_status_008',
      requestReference: 'REQ-LEG008',
      customerUid: 'cust_leg_08',
      customerName: 'Bader A.',
      customerContact: '+966507778899',
      orderType: 'pickup',
      currency: 'SAR',
      status: 'under_review',
      items: [{ itemId: 'v60-ethiopia-hot-cold', quantity: 1 }],
      createdAt: 1776000000000,
    };

    const custMapped = mapOrderRequestSnapshot('req_legacy_status_008', legacyDoc);
    const admMapped = adminMods.normalizeOrderRequest('req_legacy_status_008', legacyDoc);
    assertEqual(normalizeOrderRequestStatus('in_review'), 'reviewing', 'Customer normalizes in_review -> reviewing');
    assertEqual(normalizeOrderRequestStatus('under_review'), 'reviewing', 'Customer normalizes under_review -> reviewing');
    assertEqual(custMapped.status, 'reviewing', 'Customer snapshot maps under_review -> reviewing');
    assertEqual(admMapped.status, 'reviewing', 'Admin normalizer maps under_review -> reviewing');
    assertEqual(
      adminMods.normalizeOrderRequest('req_leg_cancelled', { ...legacyDoc, status: 'cancelled' }).status,
      'rejected',
      'Admin normalizes cancelled -> rejected safely',
    );
    assertEqual(
      mapOrderRequestSnapshot('req_leg_cancelled', { ...legacyDoc, status: 'cancelled' }).status,
      'rejected',
      'Customer normalizes cancelled -> rejected safely',
    );
    assertEqual(
      mapOrderRequestSnapshot('req_leg_canceled', { ...legacyDoc, status: 'canceled' }).status,
      'rejected',
      'Customer normalizes canceled -> rejected safely',
    );
    assertEqual(
      mapOrderRequestSnapshot('req_leg_approved', { ...legacyDoc, status: 'approved' }).status,
      'order_created',
      'Customer normalizes approved -> order_created safely',
    );
    const overlongUnknown = 'X'.repeat(90);
    const custUnknown = mapOrderRequestSnapshot('req_leg_unknown', { ...legacyDoc, status: overlongUnknown });
    const admUnknown = adminMods.normalizeOrderRequest('req_leg_unknown', { ...legacyDoc, status: overlongUnknown });
    assertEqual(custUnknown.status, 'unknown', 'Customer fails closed to unknown');
    assertEqual(admUnknown.status, 'unknown', 'Admin fails closed to unknown');
    assertEqual(custUnknown.reviewStatus, 'needs_attention', 'Customer sets needs_attention on unknown');
    assertEqual(admUnknown.reviewStatus, 'needs_attention', 'Admin sets needs_attention on unknown');
    assertEqual(custUnknown.rawStatus?.length, 64, 'Customer bounds rawStatus to 64 chars');
    assertEqual(admUnknown.rawStatus?.length, 64, 'Admin bounds rawStatus to 64 chars');
  });

  console.log(`\nStage 04N.2.4 Cross-App Summary: ${passed} passed, ${failed} failed.`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Unhandled error in stage04n24.crossapp.test.ts:', err);
  process.exit(1);
});
