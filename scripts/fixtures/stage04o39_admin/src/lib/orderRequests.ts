import {
  Timestamp,
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  type Firestore,
} from 'firebase/firestore';
import {
  CategoryItem,
  CoffeeOptionsSettings,
  DEFAULT_COFFEE_OPTIONS,
  InventoryReconciliationItem,
  InventoryReconciliationRecord,
  MenuItem,
  MilkOption,
  Order,
  OrderAuditEntry,
  OrderLineItem,
  OrderRequest,
  OrderRequestAuditAction,
  OrderRequestAuditEntry,
  OrderRequestItemInput,
  OrderRequestReviewStatus,
  OrderRequestStatus,
  OrderStatus,
  PricingConfigSettings,
  PricingValidationIssue,
  ProductCustomization,
  VALIDATION_LIMITS,
} from '../types';
import {
  AUTHORITATIVE_PRICING_VERSION,
  AuthoritativeCatalogContext,
  AuthoritativeVerificationResult,
  buildOrderDeductionMenuPatch,
  buildOrderRestorationMenuPatch,
  computeStockDeductionPlans,
  computeStockRestorationPlan,
  verifyAndPriceOrderRequest,
} from './authoritativePricing';
import { sanitizeFirestoreCustomization } from './productCustomizations';

export type OrderWorkflowErrorCode =
  | 'REQUEST_NOT_FOUND'
  | 'ORDER_NOT_FOUND'
  | 'INVALID_STATE_TRANSITION'
  | 'ALREADY_REJECTED'
  | 'ALREADY_CANCELLED'
  | 'ALREADY_PROMOTED_CONFLICT'
  | 'ALREADY_PROMOTED_ORDER_NUMBER_CONFLICT'
  | 'STOCK_DEDUCTION_UNSUPPORTED'
  | 'STOCK_RESTORATION_UNSUPPORTED'
  | 'REJECTION_REASON_REQUIRED'
  | 'VERIFICATION_FAILED'
  | 'REQUEST_ID_CONFLICT'
  | 'IDEMPOTENCY_PAYLOAD_MISMATCH'
  | 'UNAUTHORIZED_ADMIN';

export class OrderWorkflowError extends Error {
  readonly code: OrderWorkflowErrorCode;
  readonly issues: PricingValidationIssue[];

  constructor(
    code: OrderWorkflowErrorCode,
    message: string,
    issues: PricingValidationIssue[] = []
  ) {
    super(message);
    this.name = 'OrderWorkflowError';
    this.code = code;
    this.issues = issues;
  }
}

export function sanitizeIdSegment(raw: string, fallback = 'req'): string {
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return clean || fallback;
}

export function getDeterministicOrderId(requestId: string): string {
  return `ord_${sanitizeIdSegment(requestId)}`.slice(0, 128);
}

export function canCancelOrderStatus(status: OrderStatus): boolean {
  return status === 'Pending' || status === 'Preparing' || status === 'Ready';
}

export function canTransitionOrderStatus(status: OrderStatus): boolean {
  return status !== 'Cancelled' && status !== 'Completed';
}

export function buildOrderStatusUpdatePayload(
  nextStatus: OrderStatus,
  updatedAt: unknown
): { status: OrderStatus; updatedAt: unknown } {
  return {
    status: nextStatus,
    updatedAt,
  };
}

export function computeDeterministicNumericSuffix(seed: string): string {
  // FNV-1a 32-bit hash mapped deterministically into 6 digits (100000..999999)
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const unsigned = hash >>> 0;
  const sixDigits = 100000 + (unsigned % 900000);
  return String(sixDigits);
}

export function getOfficialOrderNumber(
  requestId: string,
  requestReference?: string
): string {
  const digits = computeDeterministicNumericSuffix(
    `${requestId}::${requestReference || ''}`
  );
  return `PM-${digits}`;
}

export function generateRequestReference(): string {
  const now = new Date();
  const yymmdd = [
    String(now.getFullYear()).slice(-2),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('');
  const rand = Math.floor(1000 + Math.random() * 9000);
  return `REQ-${yymmdd}-${rand}`;
}

function normalizeStatus(rawStatus: unknown): OrderRequestStatus {
  const val = typeof rawStatus === 'string' ? rawStatus.trim().toLowerCase() : '';
  switch (val) {
    case 'pending_review':
    case 'pending':
    case 'submitted':
      return 'pending_review';
    case 'reviewing':
    case 'under_review':
    case 'in_review':
      return 'reviewing';
    case 'verified':
    case 'price_verified':
      return 'verified';
    case 'rejected':
    case 'declined':
    case 'cancelled':
    case 'canceled':
      return 'rejected';
    case 'order_created':
    case 'approved':
    case 'promoted':
      return 'order_created';
    default:
      return 'unknown';
  }
}

function formatRawUnknownStatus(rawStatus: unknown): string {
  if (rawStatus === undefined || rawStatus === null) return '';
  if (typeof rawStatus === 'string') return rawStatus.trim().slice(0, 64);
  try {
    return JSON.stringify(rawStatus).slice(0, 64);
  } catch {
    return String(rawStatus).slice(0, 64);
  }
}

function normalizeReviewStatus(
  rawReview: unknown,
  status: OrderRequestStatus
): OrderRequestReviewStatus {
  if (status === 'unknown') {
    return 'needs_attention';
  }
  const val = typeof rawReview === 'string' ? rawReview.trim().toLowerCase() : '';
  if (
    val === 'unreviewed' ||
    val === 'in_review' ||
    val === 'verified' ||
    val === 'needs_attention' ||
    val === 'approved' ||
    val === 'rejected'
  ) {
    return val;
  }
  switch (status) {
    case 'reviewing':
      return 'in_review';
    case 'verified':
      return 'verified';
    case 'rejected':
      return 'rejected';
    case 'order_created':
      return 'approved';
    default:
      return 'unreviewed';
  }
}

export function truncateTextExplicit(
  text: string,
  maxLength: number
): { text: string; truncated: boolean } {
  if (maxLength <= 0) {
    return { text: '', truncated: text.length > 0 };
  }
  if (text.length <= maxLength) {
    return { text, truncated: false };
  }
  if (maxLength === 1) {
    return { text: '…', truncated: true };
  }
  const sliced = text.slice(0, maxLength - 1).trimEnd();
  return {
    text: `${sliced || text.slice(0, maxLength - 1)}…`,
    truncated: true,
  };
}

export function mergeCustomerOrderNotes(
  notesRaw: unknown,
  orderNoteRaw: unknown,
  maxLength: number = VALIDATION_LIMITS.orderRequest.notesMaxLength
): { notes?: string; orderNote?: string; truncated: boolean } {
  const primary = typeof notesRaw === 'string' ? notesRaw.trim() : '';
  const alias = typeof orderNoteRaw === 'string' ? orderNoteRaw.trim() : '';

  let combined = '';
  if (primary && alias) {
    if (primary === alias || primary.includes(alias)) {
      combined = primary;
    } else if (alias.includes(primary)) {
      combined = alias;
    } else {
      combined = `${primary} · ${alias}`;
    }
  } else {
    combined = primary || alias;
  }

  return {
    ...(combined ? { notes: combined } : {}),
    ...(alias ? { orderNote: alias } : {}),
    truncated: false,
  };
}

export function composePromotedOrderNotes(params: {
  pickupWindow?: string;
  customerNotes?: string;
  orderNote?: string;
  adminNote?: string;
  maxLength?: number;
}): {
  notes?: string;
  truncated: boolean;
  adminNoteTruncatedOrOmitted: boolean;
} {
  const maxLen = params.maxLength ?? VALIDATION_LIMITS.order.notesMaxLength;
  const rawPickup = typeof params.pickupWindow === 'string' ? params.pickupWindow.trim() : '';
  const prefix = rawPickup
    ? truncateTextExplicit(`Pickup (${rawPickup})`, 48).text
    : 'Pickup';

  const mergedCustomer = mergeCustomerOrderNotes(
    params.customerNotes,
    params.orderNote,
    maxLen
  );
  const customerText = mergedCustomer.notes || '';
  if (customerText.length > maxLen) {
    throw new Error(
      `Customer order notes (${customerText.length} chars) exceed the ${maxLen}-character limit and cannot be promoted.`
    );
  }

  const adminTrimmed = typeof params.adminNote === 'string' ? params.adminNote.trim() : '';
  const adminSegment = adminTrimmed ? `Admin: ${adminTrimmed}` : '';

  const fullParts = [prefix, customerText, adminSegment].filter(Boolean);
  const fullJoined = fullParts.join(' · ');
  if (fullJoined.length <= maxLen) {
    return {
      ...(fullJoined ? { notes: fullJoined } : {}),
      truncated: false,
      adminNoteTruncatedOrOmitted: false,
    };
  }

  // Prioritize preserving 100% of customer text before Admin suffix
  const prefixAndCustomer = [prefix, customerText].filter(Boolean).join(' · ');
  if (prefixAndCustomer.length <= maxLen) {
    const remainingForAdmin = maxLen - prefixAndCustomer.length - 3; // ' · '
    if (adminSegment && remainingForAdmin >= 12) {
      const clippedAdmin = truncateTextExplicit(adminSegment, remainingForAdmin).text;
      return {
        notes: `${prefixAndCustomer} · ${clippedAdmin}`,
        truncated: clippedAdmin !== adminSegment,
        adminNoteTruncatedOrOmitted: true,
      };
    }
    return {
      notes: prefixAndCustomer,
      truncated: Boolean(adminSegment),
      adminNoteTruncatedOrOmitted: Boolean(adminSegment),
    };
  }

  // Preserve valid customerText (<= maxLen) untouched without prefix or admin suffix
  return {
    notes: customerText,
    truncated: Boolean(adminSegment),
    adminNoteTruncatedOrOmitted: Boolean(adminSegment),
  };
}

export function normalizeOrderRequest(
  id: string,
  raw: Record<string, unknown>
): OrderRequest {
  const status = normalizeStatus(raw.status);
  const reviewStatus = normalizeReviewStatus(raw.reviewStatus, status);
  const rawStatusDisplay =
    status === 'unknown' ? formatRawUnknownStatus(raw.status) : undefined;
  const rawRef =
    typeof raw.requestReference === 'string' && raw.requestReference.trim()
      ? raw.requestReference.trim()
      : typeof raw.reference === 'string' && raw.reference.trim()
      ? raw.reference.trim()
      : `REQ-${id.slice(0, 8).toUpperCase()}`;

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items: OrderRequestItemInput[] = rawItems
    .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
    .map((entry) => ({
      itemId:
        typeof entry.itemId === 'string'
          ? entry.itemId
          : typeof entry.productId === 'string'
          ? entry.productId
          : '',
      ...(typeof entry.productId === 'string' ? { productId: entry.productId } : {}),
      ...(typeof entry.name === 'string' ? { name: entry.name } : {}),
      ...(typeof entry.nameAr === 'string' ? { nameAr: entry.nameAr } : {}),
      // Preserve raw incoming quantity (including missing/null/malformed) so strict
      // validation rejects invalid requests rather than silently defaulting to 1.
      quantity: entry.quantity as number,
      ...(typeof entry.selectedSizeId === 'string' && entry.selectedSizeId.trim()
        ? { selectedSizeId: entry.selectedSizeId.trim().slice(0, 64) }
        : {}),
      ...(typeof entry.milkOption === 'string' && entry.milkOption.trim()
        ? { milkOption: entry.milkOption.trim() as MilkOption }
        : {}),
      ...(entry.temperature === 'Hot' || entry.temperature === 'Cold'
        ? { temperature: entry.temperature }
        : {}),
      ...(Array.isArray(entry.selectedCustomizations)
        ? {
            selectedCustomizations: entry.selectedCustomizations.filter(
              (c): c is NonNullable<OrderRequestItemInput['selectedCustomizations']>[number] =>
                Boolean(c && typeof c === 'object')
            ),
          }
        : {}),
      ...(entry.selectedByGroup && typeof entry.selectedByGroup === 'object'
        ? { selectedByGroup: entry.selectedByGroup as Record<string, string[]> }
        : {}),
      ...(typeof entry.specialInstructions === 'string'
        ? { specialInstructions: entry.specialInstructions }
        : {}),
      ...(typeof entry.submittedUnitPrice === 'number'
        ? { submittedUnitPrice: entry.submittedUnitPrice }
        : {}),
      ...(typeof entry.submittedLineTotal === 'number'
        ? { submittedLineTotal: entry.submittedLineTotal }
        : {}),
      ...(typeof entry.price === 'number' ? { price: entry.price } : {}),
    }));

  const clientEstimatedTotal =
    typeof raw.clientEstimatedTotal === 'number' && Number.isFinite(raw.clientEstimatedTotal)
      ? raw.clientEstimatedTotal
      : typeof raw.estimatedTotal === 'number' && Number.isFinite(raw.estimatedTotal)
      ? raw.estimatedTotal
      : typeof raw.totalBill === 'number' && Number.isFinite(raw.totalBill)
      ? raw.totalBill
      : undefined;

  const noteResolution = mergeCustomerOrderNotes(raw.notes, raw.orderNote);

  const rawSourceApp =
    typeof raw.sourceApp === 'string' && raw.sourceApp.trim()
      ? raw.sourceApp
      : typeof raw.requestSource === 'string' && raw.requestSource.trim()
      ? raw.requestSource
      : undefined;

  const rawPricing =
    raw.verifiedPricing && typeof raw.verifiedPricing === 'object'
      ? (raw.verifiedPricing as NonNullable<OrderRequest['verifiedPricing']>)
      : undefined;
  const resolvedVerifiedTotal =
    typeof raw.verifiedTotalSar === 'number' && Number.isFinite(raw.verifiedTotalSar)
      ? raw.verifiedTotalSar
      : typeof rawPricing?.totalSar === 'number' && Number.isFinite(rawPricing.totalSar)
      ? rawPricing.totalSar
      : typeof rawPricing?.totalBillSar === 'number' && Number.isFinite(rawPricing.totalBillSar)
      ? rawPricing.totalBillSar
      : undefined;
  const normalizedVerifiedPricing = rawPricing
    ? {
        ...rawPricing,
        totalSar:
          typeof rawPricing.totalSar === 'number'
            ? rawPricing.totalSar
            : rawPricing.totalBillSar ?? 0,
        totalBillSar:
          typeof rawPricing.totalBillSar === 'number'
            ? rawPricing.totalBillSar
            : rawPricing.totalSar ?? 0,
      }
    : undefined;

  return {
    id,
    requestId:
      typeof raw.requestId === 'string' && raw.requestId.trim() ? raw.requestId.trim() : id,
    requestReference: rawRef,
    customerUid: typeof raw.customerUid === 'string' ? raw.customerUid : '',
    customerName: typeof raw.customerName === 'string' ? raw.customerName : '',
    customerContact: typeof raw.customerContact === 'string' ? raw.customerContact : '',
    orderType: 'pickup',
    pickupType: 'pickup',
    currency: 'SAR',
    ...(typeof raw.pickupWindow === 'string' ? { pickupWindow: raw.pickupWindow } : {}),
    items,
    ...(noteResolution.notes !== undefined ? { notes: noteResolution.notes } : {}),
    ...(noteResolution.orderNote !== undefined ? { orderNote: noteResolution.orderNote } : {}),
    ...(raw.notesTruncated === true ? { notesTruncated: true } : {}),
    status,
    reviewStatus,
    ...(rawStatusDisplay !== undefined ? { rawStatus: rawStatusDisplay } : {}),
    ...(rawSourceApp !== undefined ? { sourceApp: rawSourceApp } : {}),
    ...(raw.lang === 'ar' || raw.lang === 'en' ? { lang: raw.lang } : {}),
    ...(clientEstimatedTotal !== undefined ? { clientEstimatedTotal } : {}),
    ...(resolvedVerifiedTotal !== undefined ? { verifiedTotalSar: resolvedVerifiedTotal } : {}),
    ...(normalizedVerifiedPricing ? { verifiedPricing: normalizedVerifiedPricing } : {}),
    ...(Array.isArray(raw.verifiedItems)
      ? { verifiedItems: raw.verifiedItems as OrderRequest['verifiedItems'] }
      : {}),
    ...(typeof raw.reviewedBy === 'string' ? { reviewedBy: raw.reviewedBy } : {}),
    ...(typeof raw.reviewedByEmail === 'string' ? { reviewedByEmail: raw.reviewedByEmail } : {}),
    reviewedAt: (raw.reviewedAt as Timestamp | null) ?? null,
    ...(typeof raw.verifiedBy === 'string' ? { verifiedBy: raw.verifiedBy } : {}),
    ...(typeof raw.verifiedByEmail === 'string' ? { verifiedByEmail: raw.verifiedByEmail } : {}),
    verifiedAt: (raw.verifiedAt as Timestamp | null) ?? null,
    ...(typeof raw.approvedOrderId === 'string' ? { approvedOrderId: raw.approvedOrderId } : {}),
    ...(typeof raw.approvedOrderNumber === 'string'
      ? { approvedOrderNumber: raw.approvedOrderNumber }
      : {}),
    ...(typeof raw.approvedBy === 'string' ? { approvedBy: raw.approvedBy } : {}),
    ...(typeof raw.approvedByEmail === 'string' ? { approvedByEmail: raw.approvedByEmail } : {}),
    approvedAt: (raw.approvedAt as Timestamp | null) ?? null,
    ...(typeof raw.rejectedBy === 'string' ? { rejectedBy: raw.rejectedBy } : {}),
    ...(typeof raw.rejectedByEmail === 'string' ? { rejectedByEmail: raw.rejectedByEmail } : {}),
    rejectedAt: (raw.rejectedAt as Timestamp | null) ?? null,
    ...(typeof raw.rejectionReason === 'string' ? { rejectionReason: raw.rejectionReason } : {}),
    ...(Array.isArray(raw.auditTrail)
      ? { auditTrail: raw.auditTrail as OrderRequestAuditEntry[] }
      : {}),
    createdAt: (raw.createdAt as Timestamp | null) ?? null,
    updatedAt: (raw.updatedAt as Timestamp | null) ?? null,
  };
}

export interface OrderRequestTransactionContext {
  getOrderRequest(requestId: string): Promise<OrderRequest | null>;
  getOrder(orderId: string): Promise<Order | null>;
  getCatalogContext(itemIds: string[]): Promise<AuthoritativeCatalogContext>;
  getMenuItems?(itemIds: string[]): Promise<Map<string, MenuItem>>;
  getInventoryReconciliation?(orderId: string): Promise<InventoryReconciliationRecord | null>;
  getOrderNumberClaim?(orderNumber: string): Promise<Record<string, unknown> | null>;
  updateOrderRequest(requestId: string, patch: Record<string, unknown>): void;
  updateOrder?(orderId: string, patch: Record<string, unknown>): void;
  updateMenuDoc?(itemId: string, patch: Record<string, unknown>): void;
  setOrder(orderId: string, orderData: Record<string, unknown>): void;
  setInventoryReconciliation?(orderId: string, data: Record<string, unknown>): void;
  setOrderNumberClaim?(orderNumber: string, claimData: Record<string, unknown>): void;
  addAuditLog(requestId: string, entry: OrderRequestAuditEntry): void;
  addOrderAuditLog?(orderId: string, entry: OrderAuditEntry): void;
  serverTimestamp(): unknown;
  nowIso(): string;
}

export interface OrderRequestStore {
  runTransaction<T>(fn: (tx: OrderRequestTransactionContext) => Promise<T>): Promise<T>;
}

export interface AdminActor {
  uid: string;
  email?: string;
}

function assertValidAdminActor(actor: AdminActor): void {
  if (!actor || typeof actor.uid !== 'string' || !actor.uid.trim()) {
    throw new OrderWorkflowError(
      'UNAUTHORIZED_ADMIN',
      'Authenticated Admin UID is required for order request actions.'
    );
  }
}

function buildAuditEntry(params: {
  requestId: string;
  requestReference: string;
  action: OrderRequestAuditAction;
  actor: AdminActor;
  fromStatus: OrderRequestStatus;
  toStatus: OrderRequestStatus;
  note?: string;
  rejectionReason?: string;
  approvedOrderId?: string;
  approvedOrderNumber?: string;
  verifiedTotalSar?: number;
  createdAtIso: string;
  serverTs: unknown;
}): OrderRequestAuditEntry {
  const rand = Math.random().toString(36).slice(2, 7);
  const id = `audit_${Date.now()}_${params.action}_${rand}`;
  return {
    id,
    requestId: params.requestId,
    requestReference: params.requestReference,
    action: params.action,
    actorUid: params.actor.uid,
    ...(params.actor.email ? { actorEmail: params.actor.email } : {}),
    actorRole: 'admin',
    fromStatus: params.fromStatus,
    toStatus: params.toStatus,
    ...(params.note ? { note: params.note.slice(0, 240) } : {}),
    ...(params.rejectionReason
      ? { rejectionReason: params.rejectionReason.slice(0, 300) }
      : {}),
    ...(params.approvedOrderId ? { approvedOrderId: params.approvedOrderId } : {}),
    ...(params.approvedOrderNumber ? { approvedOrderNumber: params.approvedOrderNumber } : {}),
    ...(typeof params.verifiedTotalSar === 'number'
      ? { verifiedTotalSar: params.verifiedTotalSar }
      : {}),
    createdAtIso: params.createdAtIso,
    createdAt: params.serverTs as Timestamp | null,
  };
}

function appendAuditSummary(
  existingTrail: OrderRequestAuditEntry[] | undefined,
  nextEntries: OrderRequestAuditEntry[]
): OrderRequestAuditEntry[] {
  const prev = Array.isArray(existingTrail) ? existingTrail.slice(0, 25) : [];
  const remaining = Math.max(0, 25 - prev.length);
  if (remaining === 0) {
    return prev;
  }
  // Store lightweight summary snapshots (without nested Firestore sentinel objects if needed, keeping iso timestamp)
  const sanitizedNew = nextEntries.slice(0, remaining).map((e) => {
    const copy = { ...e };
    delete copy.createdAt;
    return copy;
  });
  return [...prev, ...sanitizedNew];
}

export async function startOrderRequestReview(params: {
  store: OrderRequestStore;
  requestId: string;
  actor: AdminActor;
  note?: string;
}): Promise<OrderRequest> {
  assertValidAdminActor(params.actor);
  return params.store.runTransaction(async (tx) => {
    const req = await tx.getOrderRequest(params.requestId);
    if (!req) {
      throw new OrderWorkflowError(
        'REQUEST_NOT_FOUND',
        `Order request "${params.requestId}" was not found.`
      );
    }
    if (req.status === 'rejected') {
      throw new OrderWorkflowError(
        'ALREADY_REJECTED',
        'Rejected requests cannot be moved back into review.'
      );
    }
    if (req.status === 'order_created') {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        'Promoted requests already have a live official order.'
      );
    }
    if (req.status === 'reviewing') {
      return req;
    }
    if (req.status === 'verified') {
      return req;
    }
    if (req.status !== 'pending_review') {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        `Order request has unsupported status "${req.rawStatus || req.status}" and cannot start review.`
      );
    }

    const ts = tx.serverTimestamp();
    const nowIso = tx.nowIso();
    const auditEntry = buildAuditEntry({
      requestId: req.id,
      requestReference: req.requestReference,
      action: 'start_review',
      actor: params.actor,
      fromStatus: req.status,
      toStatus: 'reviewing',
      note: params.note,
      createdAtIso: nowIso,
      serverTs: ts,
    });
    const nextTrail = appendAuditSummary(req.auditTrail, [auditEntry]);

    tx.updateOrderRequest(req.id, {
      status: 'reviewing',
      reviewStatus: 'in_review',
      reviewedBy: params.actor.uid,
      ...(params.actor.email ? { reviewedByEmail: params.actor.email } : {}),
      reviewedAt: ts,
      auditTrail: nextTrail,
      updatedAt: ts,
    });
    tx.addAuditLog(req.id, auditEntry);

    return {
      ...req,
      status: 'reviewing',
      reviewStatus: 'in_review',
      reviewedBy: params.actor.uid,
      ...(params.actor.email ? { reviewedByEmail: params.actor.email } : {}),
      auditTrail: nextTrail,
    };
  });
}

export interface OrderRequestWorkflowControlInput {
  request: Pick<OrderRequest, 'id' | 'status' | 'reviewStatus'> | null;
  loading: boolean;
  actionInFlight: string | null;
  verificationOk: boolean;
}

export interface OrderRequestWorkflowControls {
  isTerminal: boolean;
  canStartReview: boolean;
  canVerify: boolean;
  canApprove: boolean;
  canReject: boolean;
}

export function deriveOrderRequestWorkflowControls(
  input: OrderRequestWorkflowControlInput
): OrderRequestWorkflowControls {
  const { request, loading, actionInFlight, verificationOk } = input;
  if (!request) {
    return {
      isTerminal: true,
      canStartReview: false,
      canVerify: false,
      canApprove: false,
      canReject: false,
    };
  }

  const isTerminal =
    request.status === 'rejected' ||
    request.status === 'order_created' ||
    request.status === 'unknown';
  if (isTerminal) {
    return {
      isTerminal: true,
      canStartReview: false,
      canVerify: false,
      canApprove: false,
      canReject: false,
    };
  }

  if (loading || Boolean(actionInFlight)) {
    return {
      isTerminal: false,
      canStartReview: false,
      canVerify: false,
      canApprove: false,
      canReject: false,
    };
  }

  if (request.status === 'pending_review') {
    return {
      isTerminal: false,
      canStartReview: true,
      canVerify: false,
      canApprove: false,
      canReject: true,
    };
  }

  if (request.status === 'reviewing') {
    return {
      isTerminal: false,
      canStartReview: false,
      canVerify: verificationOk,
      canApprove: false,
      canReject: true,
    };
  }

  if (request.status === 'verified') {
    return {
      isTerminal: false,
      canStartReview: false,
      canVerify: false,
      canApprove: verificationOk,
      canReject: true,
    };
  }

  // Fail closed for any unrecognized runtime status value
  return {
    isTerminal: true,
    canStartReview: false,
    canVerify: false,
    canApprove: false,
    canReject: false,
  };
}

export async function verifyOrderRequest(params: {
  store: OrderRequestStore;
  requestId: string;
  actor: AdminActor;
  note?: string;
  requireReviewingStatus?: boolean;
}): Promise<{ request: OrderRequest; verification: AuthoritativeVerificationResult }> {
  assertValidAdminActor(params.actor);
  return params.store.runTransaction(async (tx) => {
    const req = await tx.getOrderRequest(params.requestId);
    if (!req) {
      throw new OrderWorkflowError(
        'REQUEST_NOT_FOUND',
        `Order request "${params.requestId}" was not found.`
      );
    }
    if (req.status === 'rejected') {
      throw new OrderWorkflowError(
        'ALREADY_REJECTED',
        'Rejected requests cannot be verified.'
      );
    }
    if (req.status === 'order_created') {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        'Order has already been created for this request.'
      );
    }
    if (
      req.status !== 'pending_review' &&
      req.status !== 'reviewing' &&
      req.status !== 'verified'
    ) {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        `Order request has unsupported status "${req.rawStatus || req.status}" and cannot be verified.`
      );
    }
    if (params.requireReviewingStatus && req.status !== 'reviewing') {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        req.status === 'pending_review'
          ? 'Order request must be moved through Start Review before verification.'
          : 'Order request has already been verified.'
      );
    }

    const itemIds = Array.from(
      new Set(
        req.items
          .map((i) => (i.itemId || i.productId || '').trim())
          .filter(Boolean)
      )
    );
    const catalog = await tx.getCatalogContext(itemIds);
    const nowIso = tx.nowIso();
    const verification = verifyAndPriceOrderRequest(req, catalog, nowIso);

    if (!verification.ok) {
      throw new OrderWorkflowError(
        'VERIFICATION_FAILED',
        verification.blockingIssues.map((i) => i.en).join(' '),
        verification.blockingIssues
      );
    }

    const ts = tx.serverTimestamp();
    const verifyEntry = buildAuditEntry({
      requestId: req.id,
      requestReference: req.requestReference,
      action: 'verify',
      actor: params.actor,
      fromStatus: req.status,
      toStatus: 'verified',
      note: params.note,
      verifiedTotalSar: verification.breakdown.totalSar,
      createdAtIso: nowIso,
      serverTs: ts,
    });
    const priceEntry = buildAuditEntry({
      requestId: req.id,
      requestReference: req.requestReference,
      action: 'price_verified',
      actor: params.actor,
      fromStatus: req.status,
      toStatus: 'verified',
      note: `Verified total ${verification.breakdown.totalSar} SAR`,
      verifiedTotalSar: verification.breakdown.totalSar,
      createdAtIso: nowIso,
      serverTs: ts,
    });
    const nextTrail = appendAuditSummary(req.auditTrail, [verifyEntry, priceEntry]);

    tx.updateOrderRequest(req.id, {
      status: 'verified',
      reviewStatus: 'verified',
      verifiedTotalSar: verification.breakdown.totalSar,
      verifiedPricing: verification.breakdown,
      verifiedItems: verification.verifiedItems,
      verifiedBy: params.actor.uid,
      ...(params.actor.email ? { verifiedByEmail: params.actor.email } : {}),
      verifiedAt: ts,
      ...(req.reviewedBy ? {} : { reviewedBy: params.actor.uid, reviewedAt: ts }),
      auditTrail: nextTrail,
      updatedAt: ts,
    });
    tx.addAuditLog(req.id, verifyEntry);
    tx.addAuditLog(req.id, priceEntry);

    return {
      request: {
        ...req,
        status: 'verified',
        reviewStatus: 'verified',
        verifiedTotalSar: verification.breakdown.totalSar,
        verifiedPricing: verification.breakdown,
        verifiedItems: verification.verifiedItems,
        verifiedBy: params.actor.uid,
        ...(params.actor.email ? { verifiedByEmail: params.actor.email } : {}),
        auditTrail: nextTrail,
      },
      verification,
    };
  });
}

export interface ApprovePromotionResult {
  idempotentReplay: boolean;
  order: Order;
  request: OrderRequest;
  verification?: AuthoritativeVerificationResult;
}

export async function approveAndPromoteOrderRequest(params: {
  store: OrderRequestStore;
  requestId: string;
  actor: AdminActor;
  note?: string;
  requireVerifiedStatus?: boolean;
  expectedVerifiedTotalSar?: number;
}): Promise<ApprovePromotionResult> {
  assertValidAdminActor(params.actor);
  const deterministicOrderId = getDeterministicOrderId(params.requestId);

  return params.store.runTransaction(async (tx) => {
    const req = await tx.getOrderRequest(params.requestId);
    if (!req) {
      throw new OrderWorkflowError(
        'REQUEST_NOT_FOUND',
        `Order request "${params.requestId}" was not found.`
      );
    }

    const existingOfficialOrder = await tx.getOrder(deterministicOrderId);

    if (req.status === 'rejected') {
      throw new OrderWorkflowError(
        'ALREADY_REJECTED',
        'Rejected order requests cannot be promoted into official orders.'
      );
    }

    if (req.status === 'order_created') {
      const existingLinkedRequestId =
        existingOfficialOrder?.sourceRequestId || existingOfficialOrder?.requestId;
      const idempotencyMatches =
        !existingOfficialOrder?.idempotencyKey ||
        existingOfficialOrder.idempotencyKey === req.id;
      const referenceMatches =
        !existingOfficialOrder?.requestReference ||
        !req.requestReference ||
        existingOfficialOrder.requestReference === req.requestReference;
      if (
        existingOfficialOrder &&
        (!req.approvedOrderId || req.approvedOrderId === deterministicOrderId) &&
        existingLinkedRequestId === req.id &&
        existingOfficialOrder.customerUid === req.customerUid &&
        idempotencyMatches &&
        referenceMatches
      ) {
        return {
          idempotentReplay: true,
          order: existingOfficialOrder,
          request: req,
        };
      }
      throw new OrderWorkflowError(
        'ALREADY_PROMOTED_CONFLICT',
        `Order request "${req.requestReference}" has inconsistent promoted order state.`
      );
    }

    if (
      req.status !== 'pending_review' &&
      req.status !== 'reviewing' &&
      req.status !== 'verified'
    ) {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        `Order request has unsupported status "${req.rawStatus || req.status}" and cannot be approved or promoted.`
      );
    }

    if (existingOfficialOrder) {
      const existingLinkedRequestId =
        existingOfficialOrder.sourceRequestId || existingOfficialOrder.requestId;
      const idempotencyMatches =
        !existingOfficialOrder.idempotencyKey ||
        existingOfficialOrder.idempotencyKey === req.id;
      if (
        existingLinkedRequestId === req.id &&
        existingOfficialOrder.customerUid === req.customerUid &&
        idempotencyMatches
      ) {
        return {
          idempotentReplay: true,
          order: existingOfficialOrder,
          request: req,
        };
      }
      throw new OrderWorkflowError(
        'ALREADY_PROMOTED_CONFLICT',
        `Target official order "${deterministicOrderId}" already exists with mismatched request ownership.`
      );
    }

    if (params.requireVerifiedStatus && req.status !== 'verified') {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        req.status === 'pending_review'
          ? 'Order request must go through Start Review and Verify Request before approval and promotion.'
          : 'Order request must complete authoritative verification (Verify Request) before approval and promotion.'
      );
    }

    // Re-read authoritative catalog docs & recompute prices inside transaction
    const itemIds = Array.from(
      new Set(
        req.items
          .map((i) => (i.itemId || i.productId || '').trim())
          .filter(Boolean)
      )
    );
    const catalog = await tx.getCatalogContext(itemIds);
    const nowIso = tx.nowIso();
    const verification = verifyAndPriceOrderRequest(req, catalog, nowIso);

    if (!verification.ok) {
      throw new OrderWorkflowError(
        'VERIFICATION_FAILED',
        verification.blockingIssues.map((i) => i.en).join(' '),
        verification.blockingIssues
      );
    }

    if (
      typeof params.expectedVerifiedTotalSar === 'number' &&
      Number.isFinite(params.expectedVerifiedTotalSar) &&
      Math.abs(verification.breakdown.totalSar - params.expectedVerifiedTotalSar) > 0.001
    ) {
      throw new OrderWorkflowError(
        'VERIFICATION_FAILED',
        `Authoritative verified total changed from ${params.expectedVerifiedTotalSar} SAR to ${verification.breakdown.totalSar} SAR. Review the updated pricing before approving.`
      );
    }

    const stockPlans = computeStockDeductionPlans(req.items, catalog);
    if (stockPlans.length > 0 && typeof tx.updateMenuDoc !== 'function') {
      throw new OrderWorkflowError(
        'STOCK_DEDUCTION_UNSUPPORTED',
        'Atomic menu stock deduction handler is required when approving stock-tracked items.'
      );
    }

    // Collision-checked deterministic PM-XXXXXX allocation BEFORE any transaction writes
    let orderNumber = getOfficialOrderNumber(req.id, req.requestReference);
    if (typeof tx.getOrderNumberClaim === 'function') {
      let claimed = false;
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const candidate =
          attempt === 0
            ? orderNumber
            : getOfficialOrderNumber(req.id, `${req.requestReference}:retry:${attempt}`);
        const existingClaim = await tx.getOrderNumberClaim(candidate);
        if (
          !existingClaim ||
          (existingClaim.requestId === req.id && existingClaim.orderId === deterministicOrderId)
        ) {
          orderNumber = candidate;
          claimed = true;
          break;
        }
      }
      if (!claimed) {
        throw new OrderWorkflowError(
          'ALREADY_PROMOTED_ORDER_NUMBER_CONFLICT',
          'Unable to allocate a unique official order number after collision retries.'
        );
      }
    }

    const ts = tx.serverTimestamp();

    const canonicalOrderItems: OrderLineItem[] = verification.verifiedItems.map((vi) => ({
      itemId: vi.itemId,
      name: vi.name,
      ...(vi.nameAr ? { nameAr: vi.nameAr } : {}),
      price: vi.price,
      basePrice: vi.basePrice,
      customizationTotal: vi.customizationTotal,
      quantity: vi.quantity,
      ...(vi.selectedSizeId ? { selectedSizeId: vi.selectedSizeId } : {}),
      ...(vi.milkOption ? { milkOption: vi.milkOption } : {}),
      ...(vi.milkExtraPrice !== undefined ? { milkExtraPrice: vi.milkExtraPrice } : {}),
      ...(vi.temperature ? { temperature: vi.temperature } : {}),
      ...(vi.selectedCustomizations && vi.selectedCustomizations.length > 0
        ? { selectedCustomizations: vi.selectedCustomizations }
        : {}),
      ...(vi.specialInstructions ? { specialInstructions: vi.specialInstructions } : {}),
      ...(vi.note ? { note: vi.note } : {}),
      ...(vi.imageUrl ? { imageUrl: vi.imageUrl } : {}),
    }));

    const composedNotes = composePromotedOrderNotes({
      pickupWindow: req.pickupWindow,
      customerNotes: req.notes,
      orderNote: req.orderNote,
      adminNote: params.note,
    });
    const pickupNotes = composedNotes.notes;
    const anyNotesTruncated = Boolean(req.notesTruncated || composedNotes.truncated);

    const officialOrderPayload: Record<string, unknown> = {
      orderNumber,
      customerUid: req.customerUid,
      customerName: req.customerName,
      customerContact: req.customerContact,
      items: canonicalOrderItems,
      subtotal: verification.breakdown.subtotalSar,
      discountTotal: verification.breakdown.discountSar,
      taxTotal: verification.breakdown.taxSar,
      totalBill: verification.breakdown.totalSar,
      currency: 'SAR',
      orderType: 'pickup',
      paymentMethod: 'pay_on_pickup',
      paymentStatus: 'unpaid',
      status: 'Pending',
      ...(pickupNotes ? { notes: pickupNotes } : {}),
      ...(anyNotesTruncated ? { notesTruncated: true } : {}),
      sourceApp: 'palm-metric-admin-stage04l',
      ...(req.lang ? { lang: req.lang } : {}),
      idempotencyKey: req.id,
      pricingVersion: AUTHORITATIVE_PRICING_VERSION,
      sourceRequestId: req.id,
      requestReference: req.requestReference,
      approvedBy: params.actor.uid,
      ...(params.actor.email ? { approvedByEmail: params.actor.email } : {}),
      approvedAt: ts,
      createdAt: ts,
      updatedAt: ts,
    };

    const auditEntries: OrderRequestAuditEntry[] = [];
    if (req.status !== 'verified') {
      auditEntries.push(
        buildAuditEntry({
          requestId: req.id,
          requestReference: req.requestReference,
          action: 'price_verified',
          actor: params.actor,
          fromStatus: req.status,
          toStatus: 'verified',
          note: `Authoritative total verified: ${verification.breakdown.totalSar} SAR`,
          verifiedTotalSar: verification.breakdown.totalSar,
          createdAtIso: nowIso,
          serverTs: ts,
        })
      );
    }
    auditEntries.push(
      buildAuditEntry({
        requestId: req.id,
        requestReference: req.requestReference,
        action: 'approve',
        actor: params.actor,
        fromStatus: req.status,
        toStatus: 'order_created',
        note: params.note,
        approvedOrderId: deterministicOrderId,
        approvedOrderNumber: orderNumber,
        verifiedTotalSar: verification.breakdown.totalSar,
        createdAtIso: nowIso,
        serverTs: ts,
      }),
      buildAuditEntry({
        requestId: req.id,
        requestReference: req.requestReference,
        action: 'order_promoted',
        actor: params.actor,
        fromStatus: req.status,
        toStatus: 'order_created',
        note: anyNotesTruncated
          ? `Created official order #${orderNumber} (notes truncated explicitly to ${VALIDATION_LIMITS.order.notesMaxLength} chars)`
          : `Created official order #${orderNumber}`,
        approvedOrderId: deterministicOrderId,
        approvedOrderNumber: orderNumber,
        verifiedTotalSar: verification.breakdown.totalSar,
        createdAtIso: nowIso,
        serverTs: ts,
      })
    );

    const nextTrail = appendAuditSummary(req.auditTrail, auditEntries);

    // Atomic writes: menu stock deductions, official /orders, /orderNumbers claim, /orderRequests update, auditLogs
    for (const plan of stockPlans) {
      const existingMenuDoc =
        catalog.menuById instanceof Map
          ? catalog.menuById.get(plan.itemId)
          : catalog.menuById[plan.itemId];
      const menuPatch = buildOrderDeductionMenuPatch({
        plan,
        existingMenuDoc: existingMenuDoc as
          | (Partial<MenuItem> & Record<string, unknown>)
          | undefined,
        updatedAt: ts,
      });
      tx.updateMenuDoc!(plan.itemId, menuPatch);
    }

    tx.setOrder(deterministicOrderId, officialOrderPayload);
    if (typeof tx.setOrderNumberClaim === 'function') {
      tx.setOrderNumberClaim(orderNumber, {
        orderNumber,
        orderId: deterministicOrderId,
        requestId: req.id,
        customerUid: req.customerUid,
        createdAt: ts,
      });
    }
    tx.updateOrderRequest(req.id, {
      status: 'order_created',
      reviewStatus: 'approved',
      approvedOrderId: deterministicOrderId,
      approvedOrderNumber: orderNumber,
      approvedBy: params.actor.uid,
      ...(params.actor.email ? { approvedByEmail: params.actor.email } : {}),
      approvedAt: ts,
      verifiedTotalSar: verification.breakdown.totalSar,
      verifiedPricing: verification.breakdown,
      verifiedItems: verification.verifiedItems,
      ...(req.verifiedBy
        ? {}
        : {
            verifiedBy: params.actor.uid,
            ...(params.actor.email ? { verifiedByEmail: params.actor.email } : {}),
            verifiedAt: ts,
          }),
      auditTrail: nextTrail,
      updatedAt: ts,
    });
    for (const entry of auditEntries) {
      tx.addAuditLog(req.id, entry);
    }

    const createdOrder: Order = {
      id: deterministicOrderId,
      orderNumber,
      customerUid: req.customerUid,
      customerName: req.customerName,
      customerContact: req.customerContact,
      items: canonicalOrderItems,
      subtotal: verification.breakdown.subtotalSar,
      discountTotal: verification.breakdown.discountSar,
      taxTotal: verification.breakdown.taxSar,
      totalBill: verification.breakdown.totalSar,
      currency: 'SAR',
      orderType: 'pickup',
      paymentMethod: 'pay_on_pickup',
      paymentStatus: 'unpaid',
      status: 'Pending',
      ...(pickupNotes ? { notes: pickupNotes } : {}),
      ...(anyNotesTruncated ? { notesTruncated: true } : {}),
      sourceApp: 'palm-metric-admin-stage04l',
      ...(req.lang ? { lang: req.lang } : {}),
      idempotencyKey: req.id,
      pricingVersion: AUTHORITATIVE_PRICING_VERSION,
      sourceRequestId: req.id,
      requestReference: req.requestReference,
      approvedBy: params.actor.uid,
      ...(params.actor.email ? { approvedByEmail: params.actor.email } : {}),
      createdAt: ts as Timestamp | null,
      updatedAt: ts as Timestamp | null,
    };

    const updatedRequest: OrderRequest = {
      ...req,
      status: 'order_created',
      reviewStatus: 'approved',
      approvedOrderId: deterministicOrderId,
      approvedOrderNumber: orderNumber,
      approvedBy: params.actor.uid,
      ...(params.actor.email ? { approvedByEmail: params.actor.email } : {}),
      verifiedTotalSar: verification.breakdown.totalSar,
      verifiedPricing: verification.breakdown,
      verifiedItems: verification.verifiedItems,
      auditTrail: nextTrail,
    };

    return {
      idempotentReplay: false,
      order: createdOrder,
      request: updatedRequest,
      verification,
    };
  });
}

export async function rejectOrderRequest(params: {
  store: OrderRequestStore;
  requestId: string;
  actor: AdminActor;
  rejectionReason: string;
}): Promise<OrderRequest> {
  assertValidAdminActor(params.actor);
  const trimmedReason = (params.rejectionReason || '').trim();
  if (trimmedReason.length < VALIDATION_LIMITS.orderRequest.rejectionReasonMinLength) {
    throw new OrderWorkflowError(
      'REJECTION_REASON_REQUIRED',
      `A clear rejection reason of at least ${VALIDATION_LIMITS.orderRequest.rejectionReasonMinLength} characters is required before rejecting an order request.`
    );
  }
  const boundedReason = trimmedReason.slice(
    0,
    VALIDATION_LIMITS.orderRequest.rejectionReasonMaxLength
  );

  return params.store.runTransaction(async (tx) => {
    const req = await tx.getOrderRequest(params.requestId);
    if (!req) {
      throw new OrderWorkflowError(
        'REQUEST_NOT_FOUND',
        `Order request "${params.requestId}" was not found.`
      );
    }
    if (req.status === 'order_created') {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        'Order has already been created and cannot be rejected as a request.'
      );
    }
    if (req.status === 'rejected') {
      throw new OrderWorkflowError(
        'ALREADY_REJECTED',
        'Order request is already rejected.'
      );
    }
    if (
      req.status !== 'pending_review' &&
      req.status !== 'reviewing' &&
      req.status !== 'verified'
    ) {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        `Order request has unsupported status "${req.rawStatus || req.status}" and cannot be rejected through the normal workflow.`
      );
    }

    const ts = tx.serverTimestamp();
    const nowIso = tx.nowIso();
    const auditEntry = buildAuditEntry({
      requestId: req.id,
      requestReference: req.requestReference,
      action: 'reject',
      actor: params.actor,
      fromStatus: req.status,
      toStatus: 'rejected',
      rejectionReason: boundedReason,
      createdAtIso: nowIso,
      serverTs: ts,
    });
    const nextTrail = appendAuditSummary(req.auditTrail, [auditEntry]);

    tx.updateOrderRequest(req.id, {
      status: 'rejected',
      reviewStatus: 'rejected',
      rejectionReason: boundedReason,
      rejectedBy: params.actor.uid,
      ...(params.actor.email ? { rejectedByEmail: params.actor.email } : {}),
      rejectedAt: ts,
      auditTrail: nextTrail,
      updatedAt: ts,
    });
    tx.addAuditLog(req.id, auditEntry);

    return {
      ...req,
      status: 'rejected',
      reviewStatus: 'rejected',
      rejectionReason: boundedReason,
      rejectedBy: params.actor.uid,
      ...(params.actor.email ? { rejectedByEmail: params.actor.email } : {}),
      auditTrail: nextTrail,
    };
  });
}

export interface CancelOfficialOrderResult {
  order: Order;
  reconciliation: InventoryReconciliationRecord;
  auditEntry: OrderAuditEntry;
  restoredItemIds: string[];
  unresolvedItemIds: string[];
}

export async function cancelOfficialOrder(params: {
  store: OrderRequestStore;
  orderId: string;
  actor: AdminActor;
  reason?: string;
}): Promise<CancelOfficialOrderResult> {
  assertValidAdminActor(params.actor);
  const trimmedReason = typeof params.reason === 'string' ? params.reason.trim().slice(0, 300) : '';

  return params.store.runTransaction(async (tx) => {
    // 1. All reads MUST occur strictly before any transaction writes
    const order = await tx.getOrder(params.orderId);
    if (!order) {
      throw new OrderWorkflowError(
        'ORDER_NOT_FOUND',
        `Official order "${params.orderId}" was not found.`
      );
    }
    if (order.status === 'Cancelled') {
      throw new OrderWorkflowError(
        'ALREADY_CANCELLED',
        `Order #${order.orderNumber} is already cancelled.`
      );
    }
    if (!canCancelOrderStatus(order.status)) {
      throw new OrderWorkflowError(
        'INVALID_STATE_TRANSITION',
        `Orders with status "${order.status}" cannot be cancelled.`
      );
    }

    const existingReconciliation =
      typeof tx.getInventoryReconciliation === 'function'
        ? await tx.getInventoryReconciliation(order.id)
        : null;
    if (existingReconciliation) {
      throw new OrderWorkflowError(
        'ALREADY_CANCELLED',
        `Order #${order.orderNumber} already has a cancellation reconciliation record.`
      );
    }

    const uniqueItemIds = Array.from(
      new Set(
        order.items
          .map((item) => (typeof item.itemId === 'string' ? item.itemId.trim() : ''))
          .filter(Boolean)
      )
    );
    const menuById: Map<string, MenuItem> | Record<string, MenuItem> =
      typeof tx.getMenuItems === 'function'
        ? await tx.getMenuItems(uniqueItemIds)
        : (await tx.getCatalogContext(uniqueItemIds)).menuById;

    const plan = computeStockRestorationPlan(order.items, menuById);
    const hasNumericRestorations = plan.items.some(
      (item) =>
        item.restored &&
        item.resolutionState === 'restored' &&
        (item.updatesStockQuantity || item.updatesStockCount)
    );

    if (hasNumericRestorations && typeof tx.updateMenuDoc !== 'function') {
      throw new OrderWorkflowError(
        'STOCK_RESTORATION_UNSUPPORTED',
        'Atomic menu stock restoration handler is required when cancelling stock-tracked orders.'
      );
    }
    if (typeof tx.updateOrder !== 'function') {
      throw new OrderWorkflowError(
        'STOCK_RESTORATION_UNSUPPORTED',
        'Transactional order update handler is required when cancelling an official order.'
      );
    }

    const ts = tx.serverTimestamp();
    const nowIso = tx.nowIso();
    const restoredItemIds: string[] = [];

    // 2. Atomic writes: restore existing valid /menu docs, update /orders, create /inventoryReconciliations, create immutable audit log
    for (const itemPlan of plan.items) {
      const menuPatch = buildOrderRestorationMenuPatch({
        plan: itemPlan,
        updatedAt: ts,
      });
      if (menuPatch) {
        tx.updateMenuDoc!(itemPlan.itemId, menuPatch);
        restoredItemIds.push(itemPlan.itemId);
      }
    }

    const orderPatch: Record<string, unknown> = {
      status: 'Cancelled',
      cancelledBy: params.actor.uid,
      ...(params.actor.email ? { cancelledByEmail: params.actor.email } : {}),
      cancelledAt: ts,
      ...(trimmedReason ? { cancellationReason: trimmedReason } : {}),
      stockRestored: plan.allResolved,
      reconciliationStatus: plan.reconciliationStatus,
      updatedAt: ts,
    };
    tx.updateOrder(order.id, orderPatch);

    const reconciliationItems: InventoryReconciliationItem[] = plan.items.map((it) => ({
      itemId: it.itemId,
      requestedQuantity: it.requestedQuantity,
      restored: it.restored,
      resolutionState: it.resolutionState,
      ...(it.previousStock !== undefined ? { previousStock: it.previousStock } : {}),
      ...(it.restoredStock !== undefined ? { restoredStock: it.restoredStock } : {}),
    }));

    const reconciliationPayload: Record<string, unknown> = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      ...(order.sourceRequestId ? { sourceRequestId: order.sourceRequestId } : {}),
      status: plan.reconciliationStatus,
      items: reconciliationItems,
      ...(plan.unresolvedItemIds.length > 0
        ? { unresolvedItemIds: plan.unresolvedItemIds }
        : {}),
      createdBy: params.actor.uid,
      ...(params.actor.email ? { createdByEmail: params.actor.email } : {}),
      createdAt: ts,
      updatedBy: params.actor.uid,
      ...(params.actor.email ? { updatedByEmail: params.actor.email } : {}),
      updatedAt: ts,
    };
    if (typeof tx.setInventoryReconciliation === 'function') {
      tx.setInventoryReconciliation(order.id, reconciliationPayload);
    }

    const rand = Math.random().toString(36).slice(2, 7);
    const auditEntry: OrderAuditEntry = {
      id: `audit_cancel_${Date.now()}_${rand}`,
      orderId: order.id,
      orderNumber: order.orderNumber,
      ...(order.sourceRequestId ? { sourceRequestId: order.sourceRequestId } : {}),
      action: 'order_cancelled',
      actorUid: params.actor.uid,
      ...(params.actor.email ? { actorEmail: params.actor.email } : {}),
      actorRole: 'admin',
      fromStatus: order.status,
      toStatus: 'Cancelled',
      stockRestored: plan.allResolved,
      reconciliationStatus: plan.reconciliationStatus,
      note: plan.allResolved
        ? `Cancelled order #${order.orderNumber} with atomic stock restoration`
        : `Cancelled order #${order.orderNumber}; inventory reconciliation pending for: ${plan.unresolvedItemIds.join(', ')}`,
      ...(trimmedReason ? { reason: trimmedReason } : {}),
      createdAtIso: nowIso,
      createdAt: ts as Timestamp | null,
    };
    if (typeof tx.addOrderAuditLog === 'function') {
      tx.addOrderAuditLog(order.id, auditEntry);
    }

    const updatedOrder: Order = {
      ...order,
      status: 'Cancelled',
      cancelledBy: params.actor.uid,
      ...(params.actor.email ? { cancelledByEmail: params.actor.email } : {}),
      cancelledAt: ts as Timestamp | null,
      ...(trimmedReason ? { cancellationReason: trimmedReason } : {}),
      stockRestored: plan.allResolved,
      reconciliationStatus: plan.reconciliationStatus,
      updatedAt: ts as Timestamp | null,
    };

    const reconciliation: InventoryReconciliationRecord = {
      orderId: order.id,
      orderNumber: order.orderNumber,
      ...(order.sourceRequestId ? { sourceRequestId: order.sourceRequestId } : {}),
      status: plan.reconciliationStatus,
      items: reconciliationItems,
      ...(plan.unresolvedItemIds.length > 0
        ? { unresolvedItemIds: plan.unresolvedItemIds }
        : {}),
      createdBy: params.actor.uid,
      ...(params.actor.email ? { createdByEmail: params.actor.email } : {}),
      createdAt: ts as Timestamp | null,
      updatedBy: params.actor.uid,
      ...(params.actor.email ? { updatedByEmail: params.actor.email } : {}),
      updatedAt: ts as Timestamp | null,
    };

    return {
      order: updatedOrder,
      reconciliation,
      auditEntry,
      restoredItemIds,
      unresolvedItemIds: plan.unresolvedItemIds,
    };
  });
}

export function createFirestoreOrderRequestStore(
  firestore: Firestore,
  fallbackCategories: CategoryItem[] = []
): OrderRequestStore {
  return {
    async runTransaction<T>(fn: (tx: OrderRequestTransactionContext) => Promise<T>): Promise<T> {
      // Pre-load categories outside transaction if small static list, or query once before transaction
      let loadedCategories = fallbackCategories;
      try {
        const catSnap = await getDocs(collection(firestore, 'categories'));
        if (!catSnap.empty) {
          loadedCategories = catSnap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CategoryItem, 'id'>),
          }));
        }
      } catch {
        // Fallback cleanly to active in-memory categories
      }

      return runTransaction(firestore, async (fsTx) => {
        const ctx: OrderRequestTransactionContext = {
          async getOrderRequest(requestId) {
            const snap = await fsTx.get(doc(firestore, 'orderRequests', requestId));
            if (!snap.exists()) return null;
            return normalizeOrderRequest(snap.id, snap.data() as Record<string, unknown>);
          },
          async getOrder(orderId) {
            const snap = await fsTx.get(doc(firestore, 'orders', orderId));
            if (!snap.exists()) return null;
            return {
              id: snap.id,
              ...(snap.data() as Omit<Order, 'id'>),
            };
          },
          async getMenuItems(itemIds) {
            const uniqueIds = Array.from(new Set(itemIds.filter(Boolean)));
            const menuSnaps = await Promise.all(
              uniqueIds.map((id) => fsTx.get(doc(firestore, 'menu', id)))
            );
            const menuById = new Map<string, MenuItem>();
            menuSnaps.forEach((snap) => {
              if (snap.exists()) {
                menuById.set(snap.id, {
                  id: snap.id,
                  ...(snap.data() as Omit<MenuItem, 'id'>),
                });
              }
            });
            return menuById;
          },
          async getInventoryReconciliation(orderId) {
            const snap = await fsTx.get(doc(firestore, 'inventoryReconciliations', orderId));
            if (!snap.exists()) return null;
            return snap.data() as InventoryReconciliationRecord;
          },
          async getCatalogContext(itemIds) {
            const uniqueIds = Array.from(new Set(itemIds.filter(Boolean)));
            const [coffeeSnap, pricingSnap, menuSnaps, customSnaps] = await Promise.all([
              fsTx.get(doc(firestore, 'settings', 'coffeeOptions')),
              fsTx.get(doc(firestore, 'settings', 'pricing')).catch(() => null),
              Promise.all(uniqueIds.map((id) => fsTx.get(doc(firestore, 'menu', id)))),
              Promise.all(
                uniqueIds.map((id) => fsTx.get(doc(firestore, 'productCustomizations', id)))
              ),
            ]);

            const menuById = new Map<string, MenuItem>();
            menuSnaps.forEach((snap) => {
              if (snap.exists()) {
                menuById.set(snap.id, {
                  id: snap.id,
                  ...(snap.data() as Omit<MenuItem, 'id'>),
                });
              }
            });

            const customizationsByProductId = new Map<string, ProductCustomization>();
            customSnaps.forEach((snap) => {
              if (snap.exists()) {
                customizationsByProductId.set(
                  snap.id,
                  sanitizeFirestoreCustomization(snap.id, snap.data() as Record<string, unknown>)
                );
              }
            });

            const coffeeOptions: CoffeeOptionsSettings = coffeeSnap.exists()
              ? {
                  ...DEFAULT_COFFEE_OPTIONS,
                  ...(coffeeSnap.data() as Partial<CoffeeOptionsSettings>),
                }
              : DEFAULT_COFFEE_OPTIONS;

            const pricingConfig: PricingConfigSettings | null =
              pricingSnap && pricingSnap.exists()
                ? (pricingSnap.data() as PricingConfigSettings)
                : null;

            return {
              menuById,
              customizationsByProductId,
              categories: loadedCategories,
              coffeeOptions,
              pricingConfig,
            };
          },
          async getOrderNumberClaim(orderNumber) {
            const snap = await fsTx.get(doc(firestore, 'orderNumbers', orderNumber));
            if (!snap.exists()) return null;
            return snap.data() as Record<string, unknown>;
          },
          updateOrderRequest(requestId, patch) {
            fsTx.update(doc(firestore, 'orderRequests', requestId), patch);
          },
          updateOrder(orderId, patch) {
            fsTx.update(doc(firestore, 'orders', orderId), patch);
          },
          updateMenuDoc(itemId, patch) {
            fsTx.update(doc(firestore, 'menu', itemId), patch);
          },
          setOrder(orderId, orderData) {
            fsTx.set(doc(firestore, 'orders', orderId), orderData);
          },
          setInventoryReconciliation(orderId, data) {
            fsTx.set(doc(firestore, 'inventoryReconciliations', orderId), data);
          },
          setOrderNumberClaim(orderNumber, claimData) {
            fsTx.set(doc(firestore, 'orderNumbers', orderNumber), claimData);
          },
          addAuditLog(requestId, entry) {
            fsTx.set(
              doc(firestore, 'orderRequests', requestId, 'auditLogs', entry.id),
              entry
            );
          },
          addOrderAuditLog(orderId, entry) {
            fsTx.set(doc(firestore, 'orders', orderId, 'auditLogs', entry.id), entry);
          },
          serverTimestamp() {
            return serverTimestamp();
          },
          nowIso() {
            return new Date().toISOString();
          },
        };

        return fn(ctx);
      });
    },
  };
}

export function subscribeAdminOrderRequests(
  firestore: Firestore,
  onData: (requests: OrderRequest[]) => void,
  onError: (err: unknown) => void
): () => void {
  const q = query(collection(firestore, 'orderRequests'), orderBy('createdAt', 'desc'));
  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs.map((d) =>
        normalizeOrderRequest(d.id, d.data() as Record<string, unknown>)
      );
      onData(list);
    },
    onError
  );
}

export function subscribeCustomerOrderRequests(
  firestore: Firestore,
  customerUid: string,
  onData: (requests: OrderRequest[]) => void,
  onError: (err: unknown) => void
): () => void {
  const q = query(
    collection(firestore, 'orderRequests'),
    where('customerUid', '==', customerUid),
    orderBy('createdAt', 'desc')
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs.map((d) =>
        normalizeOrderRequest(d.id, d.data() as Record<string, unknown>)
      );
      onData(list);
    },
    onError
  );
}

export function subscribeOrderRequestAuditLogs(
  firestore: Firestore,
  requestId: string,
  onData: (logs: OrderRequestAuditEntry[]) => void,
  onError?: (err: unknown) => void
): () => void {
  const q = query(
    collection(firestore, 'orderRequests', requestId, 'auditLogs'),
    orderBy('createdAtIso', 'asc')
  );
  return onSnapshot(
    q,
    (snapshot) => {
      const list = snapshot.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<OrderRequestAuditEntry, 'id'>),
      }));
      onData(list);
    },
    (err) => {
      onError?.(err);
    }
  );
}

function canonicalizeForHash(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return JSON.stringify(value);
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalizeForHash(v)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeForHash(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(String(value));
}

export function computeDeterministicIdempotencyHash(value: unknown): string {
  const canonical = canonicalizeForHash(value);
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

export function deriveDeterministicRequestId(
  customerUid: string,
  idempotencyKey: string
): string {
  const hash = computeDeterministicIdempotencyHash({
    customerUid: customerUid.trim(),
    idempotencyKey: idempotencyKey.trim(),
  });
  return `req_${hash}`;
}

export interface CreateOrderRequestResult {
  requestId: string;
  requestReference: string;
  idempotentReplay: boolean;
}

export interface CreateOrderRequestAdapter {
  createDoc(requestId: string, data: Record<string, unknown>): Promise<void>;
  getDocData(requestId: string): Promise<Record<string, unknown> | null>;
  allocateRandomId(): string;
}

function buildNormalizedRequestFingerprintPayload(params: {
  customerUid: string;
  customerName: string;
  customerContact: string;
  items: OrderRequestItemInput[];
  notes?: string;
  pickupWindow?: string;
  clientEstimatedTotal?: number;
  lang?: 'ar' | 'en';
  sourceApp: string;
}): Record<string, unknown> {
  return {
    customerUid: params.customerUid,
    customerName: params.customerName,
    customerContact: params.customerContact,
    items: params.items,
    notes: params.notes ?? null,
    pickupWindow: params.pickupWindow ?? null,
    clientEstimatedTotal:
      typeof params.clientEstimatedTotal === 'number'
        ? Number(params.clientEstimatedTotal.toFixed(2))
        : null,
    lang: params.lang ?? null,
    sourceApp: params.sourceApp,
  };
}

export async function createCustomerOrderRequest(
  firestore: Firestore,
  params: {
    customerUid: string;
    customerName: string;
    customerContact: string;
    items: OrderRequestItemInput[];
    notes?: string;
    pickupWindow?: string;
    clientEstimatedTotal?: number;
    lang?: 'ar' | 'en';
    sourceApp?: string;
    requestId?: string;
    idempotencyKey?: string;
    adapter?: CreateOrderRequestAdapter;
  }
): Promise<CreateOrderRequestResult> {
  if (
    !Array.isArray(params.items) ||
    params.items.length === 0 ||
    params.items.length > VALIDATION_LIMITS.orderRequest.maxItems
  ) {
    throw new OrderWorkflowError(
      'VERIFICATION_FAILED',
      'Order request must contain between 1 and 5 line items.',
      [
        {
          code:
            !Array.isArray(params.items) || params.items.length === 0
              ? 'EMPTY_ITEMS'
              : 'TOO_MANY_ITEMS',
          severity: 'error',
          en: `Order request must contain between 1 and ${VALIDATION_LIMITS.orderRequest.maxItems} line items.`,
          ar: `يجب أن يحتوي الطلب على 1 إلى ${VALIDATION_LIMITS.orderRequest.maxItems} أصناف.`,
        },
      ]
    );
  }

  for (const item of params.items) {
    const rawQty = (item as { quantity?: unknown }).quantity;
    if (
      typeof rawQty !== 'number' ||
      !Number.isSafeInteger(rawQty) ||
      rawQty < 1 ||
      rawQty > VALIDATION_LIMITS.orderRequest.maxQuantityPerItem
    ) {
      throw new OrderWorkflowError(
        'VERIFICATION_FAILED',
        `Invalid item quantity (${String(rawQty)}). Must be an integer 1–${VALIDATION_LIMITS.orderRequest.maxQuantityPerItem}.`,
        [
          {
            code: 'INVALID_QUANTITY',
            severity: 'error',
            itemId: item.itemId || item.productId,
            itemName: item.name,
            en: `Quantity for "${item.name || item.itemId || 'item'}" must be a whole integer between 1 and ${VALIDATION_LIMITS.orderRequest.maxQuantityPerItem}.`,
            ar: `الكمية للصنف "${item.name || item.itemId || 'item'}" يجب أن تكون عدداً صحيحاً من 1 إلى ${VALIDATION_LIMITS.orderRequest.maxQuantityPerItem}.`,
          },
        ]
      );
    }

    const selListCount = Array.isArray(item.selectedCustomizations)
      ? item.selectedCustomizations.length
      : 0;
    const selByGroupCount =
      item.selectedByGroup && typeof item.selectedByGroup === 'object'
        ? Object.values(item.selectedByGroup).reduce(
            (sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0),
            0
          )
        : 0;
    const selCount = Math.max(selListCount, selByGroupCount);
    if (selCount > VALIDATION_LIMITS.orderRequest.maxSelectedCustomizationsPerItem) {
      throw new OrderWorkflowError(
        'VERIFICATION_FAILED',
        `Item exceeds maximum of ${VALIDATION_LIMITS.orderRequest.maxSelectedCustomizationsPerItem} selected customizations.`,
        [
          {
            code: 'MAX_SELECTIONS_EXCEEDED',
            severity: 'error',
            itemId: item.itemId || item.productId,
            itemName: item.name,
            en: `Item exceeds maximum of ${VALIDATION_LIMITS.orderRequest.maxSelectedCustomizationsPerItem} selected customizations.`,
            ar: `يتجاوز الصنف الحد الأقصى البالغ ${VALIDATION_LIMITS.orderRequest.maxSelectedCustomizationsPerItem} تخصيصات.`,
          },
        ]
      );
    }

    if (item.specialInstructions !== undefined) {
      const maxSpecLen = VALIDATION_LIMITS.orderRequest.specialInstructionsMaxLength;
      if (
        typeof item.specialInstructions !== 'string' ||
        item.specialInstructions.length > maxSpecLen ||
        item.specialInstructions.trim().length > maxSpecLen
      ) {
        throw new OrderWorkflowError(
          'VERIFICATION_FAILED',
          `Item special instructions exceed ${maxSpecLen} characters.`,
          [
            {
              code: 'SPECIAL_INSTRUCTIONS_TOO_LONG',
              severity: 'error',
              itemId: item.itemId || item.productId,
              itemName: item.name,
              en: `Special instructions must be at most ${maxSpecLen} characters.`,
              ar: `الملاحظات الخاصة للصنف يجب ألا تتجاوز ${maxSpecLen} حرفاً.`,
            },
          ]
        );
      }
    }
  }

  if (params.notes !== undefined) {
    const maxOrderNotesLen = VALIDATION_LIMITS.orderRequest.notesMaxLength;
    if (
      typeof params.notes !== 'string' ||
      params.notes.length > maxOrderNotesLen ||
      params.notes.trim().length > maxOrderNotesLen
    ) {
      throw new OrderWorkflowError(
        'VERIFICATION_FAILED',
        `Order notes exceed ${maxOrderNotesLen} characters.`,
        [
          {
            code: 'ORDER_NOTES_TOO_LONG',
            severity: 'error',
            en: `Order notes must be at most ${maxOrderNotesLen} characters.`,
            ar: `ملاحظات الطلب يجب ألا تتجاوز ${maxOrderNotesLen} حرفاً.`,
          },
        ]
      );
    }
  }

  const explicitRequestId =
    typeof params.requestId === 'string' && params.requestId.trim()
      ? params.requestId.trim()
      : undefined;
  const trimmedIdempotencyKey =
    typeof params.idempotencyKey === 'string' && params.idempotencyKey.trim()
      ? params.idempotencyKey.trim().slice(0, 128)
      : undefined;

  if (explicitRequestId && !/^[a-zA-Z0-9_-]{1,128}$/.test(explicitRequestId)) {
    throw new OrderWorkflowError(
      'VERIFICATION_FAILED',
      'Invalid deterministic requestId format.'
    );
  }

  const adapter: CreateOrderRequestAdapter = params.adapter ?? {
    async createDoc(id, data) {
      await setDoc(doc(firestore, 'orderRequests', id), data);
    },
    async getDocData(id) {
      const snap = await getDoc(doc(firestore, 'orderRequests', id));
      return snap.exists() ? (snap.data() as Record<string, unknown>) : null;
    },
    allocateRandomId() {
      return doc(collection(firestore, 'orderRequests')).id;
    },
  };

  const isDeterministic = Boolean(explicitRequestId || trimmedIdempotencyKey);
  const requestId = explicitRequestId
    ? explicitRequestId
    : trimmedIdempotencyKey
    ? deriveDeterministicRequestId(params.customerUid, trimmedIdempotencyKey)
    : adapter.allocateRandomId();

  const requestReference = isDeterministic
    ? `REQ-${computeDeterministicNumericSuffix(requestId)}`
    : generateRequestReference();
  const resolvedSourceApp = params.sourceApp || 'palm-metric-customer-preview';
  const payloadHash = computeDeterministicIdempotencyHash(
    buildNormalizedRequestFingerprintPayload({
      customerUid: params.customerUid,
      customerName: params.customerName,
      customerContact: params.customerContact,
      items: params.items,
      notes: params.notes,
      pickupWindow: params.pickupWindow,
      clientEstimatedTotal: params.clientEstimatedTotal,
      lang: params.lang,
      sourceApp: resolvedSourceApp,
    })
  );

  const nowIso = new Date().toISOString();
  const ts = serverTimestamp();

  const initialAudit: OrderRequestAuditEntry = {
    id: `audit_${Date.now()}_submitted`,
    requestId,
    requestReference,
    action: 'submitted',
    actorUid: params.customerUid,
    actorRole: 'customer',
    toStatus: 'pending_review',
    note: 'Customer submitted order request for admin review',
    createdAtIso: nowIso,
  };

  const createPayload: Record<string, unknown> = {
    requestId,
    requestReference,
    customerUid: params.customerUid,
    customerName: params.customerName,
    customerContact: params.customerContact,
    orderType: 'pickup',
    pickupType: 'pickup',
    currency: 'SAR',
    ...(params.pickupWindow ? { pickupWindow: params.pickupWindow } : {}),
    items: params.items,
    ...(params.notes ? { notes: params.notes } : {}),
    status: 'pending_review',
    reviewStatus: 'unreviewed',
    requestSource: resolvedSourceApp,
    sourceApp: resolvedSourceApp,
    ...(params.lang ? { lang: params.lang } : {}),
    ...(typeof params.clientEstimatedTotal === 'number'
      ? { clientEstimatedTotal: Number(params.clientEstimatedTotal.toFixed(2)) }
      : {}),
    ...(trimmedIdempotencyKey ? { idempotencyKey: trimmedIdempotencyKey } : {}),
    payloadHash,
    auditTrail: [initialAudit],
    createdAt: ts,
    updatedAt: ts,
  };

  try {
    await adapter.createDoc(requestId, createPayload);
    return { requestId, requestReference, idempotentReplay: false };
  } catch (createErr) {
    const code = (createErr as { code?: string })?.code;
    const msg = createErr instanceof Error ? createErr.message.toLowerCase() : '';
    const isCollisionOrDenied =
      code === 'already-exists' ||
      code === 'permission-denied' ||
      msg.includes('already exists') ||
      msg.includes('permission');

    if (!isDeterministic || !isCollisionOrDenied) {
      throw createErr;
    }

    let existingRaw: Record<string, unknown> | null = null;
    try {
      existingRaw = await adapter.getDocData(requestId);
    } catch {
      // Security rules deny reading another customer's request document
      throw new OrderWorkflowError(
        'REQUEST_ID_CONFLICT',
        `Order request "${requestId}" already exists under another customer or cannot be accessed.`
      );
    }

    if (!existingRaw) {
      // Document does not exist; create was rejected due to invalid payload/rules
      throw createErr;
    }

    if (existingRaw.customerUid !== params.customerUid) {
      throw new OrderWorkflowError(
        'REQUEST_ID_CONFLICT',
        `Order request "${requestId}" belongs to another customer and cannot be overwritten.`
      );
    }

    const existingPayloadHash =
      typeof existingRaw.payloadHash === 'string' && existingRaw.payloadHash
        ? existingRaw.payloadHash
        : computeDeterministicIdempotencyHash(
            buildNormalizedRequestFingerprintPayload({
              customerUid: String(existingRaw.customerUid || ''),
              customerName: String(existingRaw.customerName || ''),
              customerContact: String(existingRaw.customerContact || ''),
              items: Array.isArray(existingRaw.items)
                ? (existingRaw.items as OrderRequestItemInput[])
                : [],
              notes: typeof existingRaw.notes === 'string' ? existingRaw.notes : undefined,
              pickupWindow:
                typeof existingRaw.pickupWindow === 'string'
                  ? existingRaw.pickupWindow
                  : undefined,
              clientEstimatedTotal:
                typeof existingRaw.clientEstimatedTotal === 'number'
                  ? existingRaw.clientEstimatedTotal
                  : undefined,
              lang:
                existingRaw.lang === 'ar' || existingRaw.lang === 'en'
                  ? existingRaw.lang
                  : undefined,
              sourceApp: String(
                existingRaw.sourceApp || existingRaw.requestSource || 'palm-metric-customer-preview'
              ),
            })
          );

    if (existingPayloadHash !== payloadHash) {
      throw new OrderWorkflowError(
        'IDEMPOTENCY_PAYLOAD_MISMATCH',
        `Order request "${requestId}" already exists with a different payload.`
      );
    }

    const existingRef =
      typeof existingRaw.requestReference === 'string' && existingRaw.requestReference.trim()
        ? existingRaw.requestReference.trim()
        : requestReference;

    return {
      requestId,
      requestReference: existingRef,
      idempotentReplay: true,
    };
  }
}
