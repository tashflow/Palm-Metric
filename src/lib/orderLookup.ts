import type {
  Order,
  OrderRequest,
  OrderRequestItem,
  TrackedOrderMeta,
} from '../types';

export type OrderLookupStatus = 'found' | 'not_found' | 'unauthenticated' | 'unauthorized';

export interface OrderLookupResolution {
  status: OrderLookupStatus;
  targetId?: string;
  targetKind?: 'order' | 'request';
  promotedFromRequestId?: string;
  promotedOrderNumber?: string;
}

function isMilkGroupSelection(sel: { groupId: string; optionId: string }): boolean {
  const blob = `${sel.groupId}`.toLowerCase();
  return blob === 'legacy-milk' || /milk|حليب/.test(blob);
}

function isSizeGroupSelection(sel: { groupId: string; optionId: string }): boolean {
  const blob = sel.groupId.trim().toLowerCase();
  return /^(size|cup[-_]?size)$/.test(blob) || /size|حجم/.test(blob);
}

export function formatOrderRequestItemBadges(item: OrderRequestItem): string[] {
  const selections = item.selectedCustomizations ?? [];
  const hasSizeSelection = selections.some(isSizeGroupSelection);
  const hasMilkSelection = selections.some(isMilkGroupSelection);

  const badges: string[] = [];
  if (item.selectedSizeId && !hasSizeSelection) {
    badges.push(item.selectedSizeId);
  }
  if (item.milkOption && item.milkOption !== 'none' && !hasMilkSelection) {
    badges.push(item.milkOption);
  }
  selections.forEach((sel) => {
    if (sel.optionId) {
      badges.push(sel.optionId);
    }
  });
  return badges;
}

function isPromotedRequest(req: OrderRequest): boolean {
  return (
    req.status === 'order_created' &&
    typeof req.approvedOrderId === 'string' &&
    req.approvedOrderId.trim().length > 0
  );
}

function isOwnedMetaEntry(
  meta: TrackedOrderMeta,
  customerUid: string | null | undefined,
): boolean {
  const metaUid =
    meta.requestSnapshot?.customerUid || meta.receiptSnapshot?.customerUid;
  if (!customerUid) {
    return meta.id.startsWith('wa-') || !metaUid;
  }
  if (!metaUid) {
    return meta.id.startsWith('wa-');
  }
  return metaUid === customerUid;
}

export function resolveOwnerScopedOrderLookup(params: {
  query: string;
  customerUid: string | null | undefined;
  orders: Order[];
  requests: OrderRequest[];
  recentOrders?: TrackedOrderMeta[];
  permissionDenied?: boolean;
}): OrderLookupResolution {
  const raw = params.query.trim();
  if (!raw) {
    return { status: params.customerUid ? 'not_found' : 'unauthenticated' };
  }
  const upper = raw.toUpperCase();
  const uid = typeof params.customerUid === 'string' ? params.customerUid.trim() : '';

  const ownedOrders = uid
    ? params.orders.filter((o) => !o.customerUid || o.customerUid === uid)
    : params.orders.filter((o) => !o.customerUid);

  const ownedRequests = uid
    ? params.requests.filter((r) => r.customerUid === uid)
    : [];

  // 1. Direct Order ID match
  const orderById = ownedOrders.find(
    (o) => o.id === raw || o.id.toUpperCase() === upper,
  );
  if (orderById) {
    return { status: 'found', targetId: orderById.id, targetKind: 'order' };
  }

  // 2. Order Number match (e.g. PM-1042)
  const orderByNum = ownedOrders.find(
    (o) => o.orderNumber.trim().toUpperCase() === upper,
  );
  if (orderByNum) {
    return { status: 'found', targetId: orderByNum.id, targetKind: 'order' };
  }

  // 3. Request ID / requestReference / requestNumber match (auto-resolves promoted orders)
  const reqMatch = ownedRequests.find(
    (r) =>
      r.id === raw ||
      r.requestId === raw ||
      (r.requestReference ?? '').trim().toUpperCase() === upper ||
      r.requestNumber.trim().toUpperCase() === upper,
  );
  if (reqMatch) {
    if (isPromotedRequest(reqMatch) && reqMatch.approvedOrderId) {
      return {
        status: 'found',
        targetId: reqMatch.approvedOrderId,
        targetKind: 'order',
        promotedFromRequestId: reqMatch.id,
        promotedOrderNumber: reqMatch.approvedOrderNumber,
      };
    }
    return { status: 'found', targetId: reqMatch.id, targetKind: 'request' };
  }

  // 4. Promoted approvedOrderNumber or approvedOrderId stored on an owned request
  const reqByApproved = ownedRequests.find(
    (r) =>
      Boolean(r.approvedOrderId) &&
      (r.approvedOrderId === raw ||
        (r.approvedOrderNumber ?? '').trim().toUpperCase() === upper),
  );
  if (reqByApproved?.approvedOrderId) {
    return {
      status: 'found',
      targetId: reqByApproved.approvedOrderId,
      targetKind: 'order',
      promotedFromRequestId: reqByApproved.id,
      promotedOrderNumber: reqByApproved.approvedOrderNumber,
    };
  }

  // 5. Promoted Order matched via sourceRequestId or requestReference
  const orderBySourceReq = ownedOrders.find(
    (o) =>
      o.sourceRequestId === raw ||
      (o.requestReference ?? '').trim().toUpperCase() === upper,
  );
  if (orderBySourceReq) {
    return {
      status: 'found',
      targetId: orderBySourceReq.id,
      targetKind: 'order',
      promotedFromRequestId: orderBySourceReq.sourceRequestId,
      promotedOrderNumber: orderBySourceReq.orderNumber,
    };
  }

  // 6. Local offline/recent receipt fallback (strictly scoped to current UID / offline wa-*)
  const ownedRecent = (params.recentOrders ?? []).filter((m) =>
    isOwnedMetaEntry(m, uid),
  );
  const recentMatch = ownedRecent.find(
    (m) =>
      m.id === raw ||
      m.id.toUpperCase() === upper ||
      m.orderNumber.trim().toUpperCase() === upper ||
      m.requestSnapshot?.requestId === raw ||
      (m.requestSnapshot?.requestReference ?? '').trim().toUpperCase() === upper,
  );
  if (recentMatch) {
    if (
      recentMatch.requestSnapshot &&
      isPromotedRequest(recentMatch.requestSnapshot) &&
      recentMatch.requestSnapshot.approvedOrderId
    ) {
      return {
        status: 'found',
        targetId: recentMatch.requestSnapshot.approvedOrderId,
        targetKind: 'order',
        promotedFromRequestId: recentMatch.id,
        promotedOrderNumber: recentMatch.requestSnapshot.approvedOrderNumber,
      };
    }
    const kind =
      recentMatch.kind === 'request' || recentMatch.id.startsWith('req_')
        ? 'request'
        : 'order';
    return { status: 'found', targetId: recentMatch.id, targetKind: kind };
  }

  if (params.permissionDenied) {
    return { status: 'unauthorized' };
  }
  if (!uid) {
    return { status: 'unauthenticated' };
  }
  return { status: 'not_found' };
}
