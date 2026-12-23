import type { Order, OrderStatus } from '../types';

export const TERMINAL_ORDER_STATUSES = ['Completed', 'Cancelled'] as const satisfies readonly OrderStatus[];

export function parseOrderStatusStrict(rawStatus: unknown): OrderStatus | null {
  if (typeof rawStatus !== 'string') return null;
  const normalized = rawStatus.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!normalized) return null;

  switch (normalized) {
    case 'pending':
    case 'pending_review':
    case 'new':
      return 'Pending';
    case 'preparing':
    case 'in_progress':
    case 'making':
    case 'accepted':
      return 'Preparing';
    case 'ready':
    case 'ready_for_pickup':
      return 'Ready';
    case 'completed':
    case 'complete':
    case 'done':
    case 'finished':
    case 'picked_up':
      return 'Completed';
    case 'cancelled':
    case 'canceled':
    case 'void':
      return 'Cancelled';
    default:
      return null;
  }
}

export function normalizeOrderStatus(rawStatus: unknown): OrderStatus {
  return parseOrderStatusStrict(rawStatus) ?? 'Pending';
}

export function isTerminalOrderStatus(status: unknown): boolean {
  const parsed = parseOrderStatusStrict(status);
  return parsed === 'Completed' || parsed === 'Cancelled';
}

export function canTransitionOrderStatus(fromStatus: unknown, toStatus: unknown): boolean {
  const from = parseOrderStatusStrict(fromStatus);
  const to = parseOrderStatusStrict(toStatus);
  if (!from || !to) return false;

  if (from === 'Completed' || from === 'Cancelled') {
    // Terminal orders cannot transition back to active states or switch terminal polarity.
    return to === from;
  }

  return true;
}

export function reconcileOrderWithTerminalGuard(
  previousOrder: Order | null | undefined,
  incomingOrder: Order | null,
): Order | null {
  if (!incomingOrder) return null;

  const incomingStatus = normalizeOrderStatus(incomingOrder.status);
  if (!previousOrder || previousOrder.id !== incomingOrder.id) {
    return {
      ...incomingOrder,
      status: incomingStatus,
    };
  }

  const prevStatus = normalizeOrderStatus(previousOrder.status);
  if (isTerminalOrderStatus(prevStatus) && !canTransitionOrderStatus(prevStatus, incomingStatus)) {
    return {
      ...incomingOrder,
      status: prevStatus,
    };
  }

  return {
    ...incomingOrder,
    status: incomingStatus,
  };
}

export function reconcileOrderListWithTerminalGuard(
  previousOrders: Order[],
  incomingOrders: Order[],
): Order[] {
  const prevById = new Map<string, Order>();
  previousOrders.forEach((order) => {
    prevById.set(order.id, order);
  });

  return incomingOrders.map((incoming) => {
    const prev = prevById.get(incoming.id);
    return reconcileOrderWithTerminalGuard(prev, incoming) ?? incoming;
  });
}

export function shouldRingOrderReadyAlarm(
  order: Pick<Order, 'id' | 'status'> | null | undefined,
  stoppedOrderIds: readonly string[],
): boolean {
  if (!order) return false;
  const normalized = normalizeOrderStatus(order.status);
  if (normalized !== 'Ready') return false;
  return !stoppedOrderIds.includes(order.id);
}
