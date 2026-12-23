import { canonicalizeProductId } from '../data/menu';
import {
  getMaxAllowedQtyForItem,
  MAX_CART_LINE_ITEMS,
  MAX_ITEM_CUSTOMIZATIONS_CAP,
  MAX_ITEM_QUANTITY_CAP,
  MAX_LINE_NOTE_LENGTH,
} from './customization';
import { buildCartKey, roundCurrency } from './format';
import type { CartItem, MenuItem, OrderLineItem, TempChoice } from '../types';

export type CartValidationErrorCode =
  | 'EMPTY_ITEMS'
  | 'INVALID_ITEM_ID'
  | 'INVALID_QUANTITY'
  | 'MAX_ITEMS_EXCEEDED'
  | 'MAX_QUANTITY_EXCEEDED'
  | 'MAX_CUSTOMIZATIONS_EXCEEDED'
  | 'SPECIAL_INSTRUCTIONS_TOO_LONG'
  | 'ITEM_UNAVAILABLE'
  | 'INSUFFICIENT_STOCK';

export interface CartValidationIssue {
  code: CartValidationErrorCode;
  itemId?: string;
  cartKey?: string;
  maxAllowed?: number;
}

export type CartMutationResult =
  | { ok: true; cart: CartItem[]; addedQuantity?: number }
  | { ok: false; error: CartValidationIssue };

export function isValidOrderQuantity(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_ITEM_QUANTITY_CAP
  );
}

export function validateCartLimits(
  cart: CartItem[],
  menuItems: MenuItem[] = [],
): CartValidationIssue[] {
  const issues: CartValidationIssue[] = [];
  if (!Array.isArray(cart)) return [{ code: 'EMPTY_ITEMS' }];

  if (cart.length > MAX_CART_LINE_ITEMS) {
    issues.push({ code: 'MAX_ITEMS_EXCEEDED', maxAllowed: MAX_CART_LINE_ITEMS });
  }

  const menuLookup = new Map<string, MenuItem>();
  menuItems.forEach((m) => menuLookup.set(m.id, m));

  const skuTotals = new Map<string, number>();

  for (const item of cart) {
    if (!item || typeof item.itemId !== 'string' || !item.itemId.trim()) {
      issues.push({ code: 'INVALID_ITEM_ID', cartKey: item?.cartKey });
      continue;
    }

    if (!isValidOrderQuantity(item.quantity)) {
      issues.push({
        code: 'INVALID_QUANTITY',
        itemId: item.itemId,
        cartKey: item.cartKey,
        maxAllowed: MAX_ITEM_QUANTITY_CAP,
      });
    } else {
      skuTotals.set(item.itemId, (skuTotals.get(item.itemId) ?? 0) + item.quantity);
    }

    if (
      Array.isArray(item.customizations) &&
      item.customizations.length > MAX_ITEM_CUSTOMIZATIONS_CAP
    ) {
      issues.push({
        code: 'MAX_CUSTOMIZATIONS_EXCEEDED',
        itemId: item.itemId,
        cartKey: item.cartKey,
        maxAllowed: MAX_ITEM_CUSTOMIZATIONS_CAP,
      });
    }

    if (typeof item.note === 'string' && item.note.trim().length > MAX_LINE_NOTE_LENGTH) {
      issues.push({
        code: 'SPECIAL_INSTRUCTIONS_TOO_LONG',
        itemId: item.itemId,
        cartKey: item.cartKey,
        maxAllowed: MAX_LINE_NOTE_LENGTH,
      });
    }
  }

  for (const [itemId, totalQty] of skuTotals.entries()) {
    const liveItem = menuLookup.get(itemId);
    if (liveItem && !liveItem.inStock) {
      issues.push({ code: 'ITEM_UNAVAILABLE', itemId, maxAllowed: 0 });
      continue;
    }
    const maxAllowed = getMaxAllowedQtyForItem(liveItem);
    if (totalQty > MAX_ITEM_QUANTITY_CAP) {
      issues.push({
        code: 'MAX_QUANTITY_EXCEEDED',
        itemId,
        maxAllowed: MAX_ITEM_QUANTITY_CAP,
      });
    } else if (liveItem && totalQty > maxAllowed) {
      issues.push({
        code: 'INSUFFICIENT_STOCK',
        itemId,
        maxAllowed,
      });
    }
  }

  return issues;
}

export function migrateLegacyCartItems(items: CartItem[]): CartItem[] {
  if (!Array.isArray(items)) return [];
  const merged = new Map<string, CartItem>();

  items.forEach((entry) => {
    if (!entry || typeof entry !== 'object' || !entry.itemId) return;
    const canonicalId = canonicalizeProductId(entry.itemId);
    const note = typeof entry.note === 'string' ? entry.note : '';
    const customizations = Array.isArray(entry.customizations) ? entry.customizations : undefined;
    const nextCartKey =
      canonicalId !== entry.itemId || !entry.cartKey
        ? buildCartKey(canonicalId, note, entry.temp, customizations)
        : entry.cartKey;

    // Preserve raw quantity (including 0, negative, fractional, NaN, Infinity, or > 50)
    // so downstream validation rejects invalid entries explicitly without silent clamping.
    const existing = merged.get(nextCartKey);
    if (existing) {
      const bothValid = isValidOrderQuantity(existing.quantity) && isValidOrderQuantity(entry.quantity);
      existing.quantity = bothValid ? existing.quantity + entry.quantity : Number.NaN;
    } else {
      merged.set(nextCartKey, {
        ...entry,
        cartKey: nextCartKey,
        itemId: canonicalId,
        note,
        quantity: entry.quantity,
        price: roundCurrency(Number(entry.price) || 0),
      });
    }
  });

  // Never silently truncate > 5 lines or > 8 customizations; downstream validation blocks explicitly.
  return Array.from(merged.values());
}

export function migrateAndValidateLegacyCart(
  items: CartItem[],
  menuItems: MenuItem[] = [],
): { items: CartItem[]; issues: CartValidationIssue[] } {
  if (!Array.isArray(items)) {
    return { items: [], issues: [] };
  }
  const merged = new Map<string, CartItem>();

  items.forEach((entry) => {
    if (!entry || typeof entry !== 'object') return;
    const rawId = typeof entry.itemId === 'string' ? entry.itemId.trim() : '';
    const canonicalId = rawId ? canonicalizeProductId(rawId) : '';
    const note = typeof entry.note === 'string' ? entry.note : '';
    const customizations = Array.isArray(entry.customizations) ? entry.customizations : undefined;
    const nextCartKey =
      canonicalId !== entry.itemId || !entry.cartKey
        ? buildCartKey(canonicalId || 'invalid-item', note, entry.temp, customizations)
        : entry.cartKey;

    const existing = merged.get(nextCartKey);
    if (existing) {
      const bothValid = isValidOrderQuantity(existing.quantity) && isValidOrderQuantity(entry.quantity);
      existing.quantity = bothValid
        ? existing.quantity + entry.quantity
        : Number.NaN;
    } else {
      merged.set(nextCartKey, {
        ...entry,
        cartKey: nextCartKey,
        itemId: canonicalId,
        note,
        quantity: entry.quantity,
        price: roundCurrency(Number(entry.price) || 0),
      });
    }
  });

  const migrated = Array.from(merged.values());
  const issues = validateCartLimits(migrated, menuItems);
  return { items: migrated, issues };
}

export function planCartAddItem(params: {
  cart: CartItem[];
  item: MenuItem;
  liveItem?: MenuItem;
  quantity: number;
  note: string;
  temp?: TempChoice;
  customizationPayload?: {
    basePrice: number;
    optionsTotal: number;
    unitPrice: number;
    selectedItems: CartItem['customizations'];
    configUpdatedAtMs?: number;
  };
}): CartMutationResult {
  const effectiveItem = params.liveItem ?? params.item;
  if (!effectiveItem || !effectiveItem.id || !effectiveItem.id.trim()) {
    return { ok: false, error: { code: 'INVALID_ITEM_ID' } };
  }
  if (!effectiveItem.inStock) {
    return { ok: false, error: { code: 'ITEM_UNAVAILABLE', itemId: effectiveItem.id, maxAllowed: 0 } };
  }
  if (!isValidOrderQuantity(params.quantity)) {
    return {
      ok: false,
      error: {
        code: 'INVALID_QUANTITY',
        itemId: effectiveItem.id,
        maxAllowed: MAX_ITEM_QUANTITY_CAP,
      },
    };
  }

  const selectedCustomizations = params.customizationPayload?.selectedItems;
  if (
    Array.isArray(selectedCustomizations) &&
    selectedCustomizations.length > MAX_ITEM_CUSTOMIZATIONS_CAP
  ) {
    return {
      ok: false,
      error: {
        code: 'MAX_CUSTOMIZATIONS_EXCEEDED',
        itemId: effectiveItem.id,
        maxAllowed: MAX_ITEM_CUSTOMIZATIONS_CAP,
      },
    };
  }

  const cleanNote = typeof params.note === 'string' ? params.note.trim() : '';
  if (cleanNote.length > MAX_LINE_NOTE_LENGTH) {
    return {
      ok: false,
      error: {
        code: 'SPECIAL_INSTRUCTIONS_TOO_LONG',
        itemId: effectiveItem.id,
        maxAllowed: MAX_LINE_NOTE_LENGTH,
      },
    };
  }

  const cartKey = buildCartKey(effectiveItem.id, cleanNote, params.temp, selectedCustomizations);
  const existingLine = params.cart.find((c) => c.cartKey === cartKey);

  if (!existingLine && params.cart.length >= MAX_CART_LINE_ITEMS) {
    return {
      ok: false,
      error: {
        code: 'MAX_ITEMS_EXCEEDED',
        itemId: effectiveItem.id,
        maxAllowed: MAX_CART_LINE_ITEMS,
      },
    };
  }

  const maxAllowedSku = getMaxAllowedQtyForItem(effectiveItem);
  const currentSkuQty = params.cart
    .filter((c) => c.itemId === effectiveItem.id)
    .reduce((sum, c) => sum + (Number.isFinite(c.quantity) ? c.quantity : 0), 0);
  const projectedSkuQty = currentSkuQty + params.quantity;

  if (projectedSkuQty > MAX_ITEM_QUANTITY_CAP) {
    return {
      ok: false,
      error: {
        code: 'MAX_QUANTITY_EXCEEDED',
        itemId: effectiveItem.id,
        maxAllowed: MAX_ITEM_QUANTITY_CAP,
      },
    };
  }
  if (projectedSkuQty > maxAllowedSku) {
    return {
      ok: false,
      error: {
        code: 'INSUFFICIENT_STOCK',
        itemId: effectiveItem.id,
        maxAllowed: maxAllowedSku,
      },
    };
  }

  const unitPrice = params.customizationPayload
    ? roundCurrency(params.customizationPayload.unitPrice)
    : roundCurrency(effectiveItem.price);

  const nextCart: CartItem[] = existingLine
    ? params.cart.map((c) =>
        c.cartKey === cartKey ? { ...c, quantity: c.quantity + params.quantity } : c,
      )
    : [
        ...params.cart,
        {
          cartKey,
          itemId: effectiveItem.id,
          name: effectiveItem.name,
          nameAr: effectiveItem.nameAr,
          nameEn: effectiveItem.nameEn,
          price: unitPrice,
          basePrice: params.customizationPayload
            ? params.customizationPayload.basePrice
            : roundCurrency(effectiveItem.price),
          customizationTotal: params.customizationPayload?.optionsTotal,
          customizations:
            selectedCustomizations && selectedCustomizations.length > 0
              ? selectedCustomizations
              : undefined,
          customizationUpdatedAtMs: params.customizationPayload?.configUpdatedAtMs,
          imageUrl: effectiveItem.imageUrl,
          quantity: params.quantity,
          note: cleanNote,
          temp: params.temp,
        },
      ];

  return { ok: true, cart: nextCart, addedQuantity: params.quantity };
}

export function planCartUpdateQty(params: {
  cart: CartItem[];
  cartKey: string;
  delta: number;
  menuItems?: MenuItem[];
}): CartMutationResult {
  if (
    typeof params.delta !== 'number' ||
    !Number.isFinite(params.delta) ||
    !Number.isInteger(params.delta) ||
    params.delta === 0
  ) {
    return {
      ok: false,
      error: {
        code: 'INVALID_QUANTITY',
        cartKey: params.cartKey,
        maxAllowed: MAX_ITEM_QUANTITY_CAP,
      },
    };
  }

  const target = params.cart.find((c) => c.cartKey === params.cartKey);
  if (!target) {
    return { ok: true, cart: params.cart };
  }

  const nextQty = target.quantity + params.delta;
  if (params.delta > 0) {
    if (!isValidOrderQuantity(nextQty)) {
      return {
        ok: false,
        error: {
          code: 'MAX_QUANTITY_EXCEEDED',
          itemId: target.itemId,
          cartKey: target.cartKey,
          maxAllowed: MAX_ITEM_QUANTITY_CAP,
        },
      };
    }

    const liveItem = params.menuItems?.find((m) => m.id === target.itemId);
    const maxSkuCap = getMaxAllowedQtyForItem(liveItem);
    const otherSkuQty = params.cart
      .filter((c) => c.itemId === target.itemId && c.cartKey !== params.cartKey)
      .reduce((sum, c) => sum + (Number.isFinite(c.quantity) ? c.quantity : 0), 0);

    if (otherSkuQty + nextQty > MAX_ITEM_QUANTITY_CAP) {
      return {
        ok: false,
        error: {
          code: 'MAX_QUANTITY_EXCEEDED',
          itemId: target.itemId,
          cartKey: target.cartKey,
          maxAllowed: MAX_ITEM_QUANTITY_CAP,
        },
      };
    }

    if (otherSkuQty + nextQty > maxSkuCap) {
      return {
        ok: false,
        error: {
          code: liveItem && !liveItem.inStock ? 'ITEM_UNAVAILABLE' : 'INSUFFICIENT_STOCK',
          itemId: target.itemId,
          cartKey: target.cartKey,
          maxAllowed: maxSkuCap,
        },
      };
    }
  }

  const nextCart = params.cart
    .map((c) => (c.cartKey === params.cartKey ? { ...c, quantity: nextQty } : c))
    .filter((c) => c.quantity > 0);

  return { ok: true, cart: nextCart };
}

export function planReorderCart(
  items: OrderLineItem[],
  menuItems: MenuItem[] = [],
): CartMutationResult {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, error: { code: 'EMPTY_ITEMS' } };
  }

  const mergedMap = new Map<string, CartItem>();

  for (const line of items) {
    const rawId = typeof line?.itemId === 'string' ? line.itemId.trim() : '';
    const canonicalId = rawId ? canonicalizeProductId(rawId) : '';
    if (!canonicalId) {
      return { ok: false, error: { code: 'INVALID_ITEM_ID' } };
    }

    if (!isValidOrderQuantity(line.quantity)) {
      return {
        ok: false,
        error: {
          code: 'INVALID_QUANTITY',
          itemId: canonicalId,
          maxAllowed: MAX_ITEM_QUANTITY_CAP,
        },
      };
    }

    const customizations =
      Array.isArray(line.selectedCustomizations) && line.selectedCustomizations.length > 0
        ? line.selectedCustomizations
        : undefined;

    if (customizations && customizations.length > MAX_ITEM_CUSTOMIZATIONS_CAP) {
      return {
        ok: false,
        error: {
          code: 'MAX_CUSTOMIZATIONS_EXCEEDED',
          itemId: canonicalId,
          maxAllowed: MAX_ITEM_CUSTOMIZATIONS_CAP,
        },
      };
    }

    const catalogMatch = menuItems.find((m) => m.id === canonicalId || m.id === line.itemId);
    if (catalogMatch && !catalogMatch.inStock) {
      return {
        ok: false,
        error: {
          code: 'ITEM_UNAVAILABLE',
          itemId: canonicalId,
          maxAllowed: 0,
        },
      };
    }

    const rawNote = (line.specialInstructions ?? line.note ?? '').trim();
    let parsedTemp: TempChoice | undefined =
      line.temperature === 'Hot'
        ? 'hot'
        : line.temperature === 'Cold'
          ? 'cold'
          : undefined;
    let cleanNote = rawNote;

    if (!line.specialInstructions) {
      if (rawNote.startsWith('Hot · ')) {
        parsedTemp = 'hot';
        cleanNote = rawNote.slice(6).trim();
      } else if (rawNote === 'Hot') {
        parsedTemp = 'hot';
        cleanNote = '';
      } else if (rawNote.startsWith('Cold · ')) {
        parsedTemp = 'cold';
        cleanNote = rawNote.slice(7).trim();
      } else if (rawNote === 'Cold') {
        parsedTemp = 'cold';
        cleanNote = '';
      }
    }

    if (cleanNote.length > MAX_LINE_NOTE_LENGTH) {
      return {
        ok: false,
        error: {
          code: 'SPECIAL_INSTRUCTIONS_TOO_LONG',
          itemId: canonicalId,
          maxAllowed: MAX_LINE_NOTE_LENGTH,
        },
      };
    }

    const customTotal = customizations
      ? roundCurrency(customizations.reduce((s, c) => s + c.additionalPrice, 0))
      : line.customizationTotal;
    const basePrice = catalogMatch
      ? roundCurrency(catalogMatch.price)
      : roundCurrency(line.basePrice ?? Math.max(0, line.price - (customTotal ?? 0)));
    const unitPrice = roundCurrency(basePrice + (customTotal ?? 0));

    const cartKey = buildCartKey(canonicalId, cleanNote, parsedTemp, customizations);
    const existing = mergedMap.get(cartKey);

    if (!existing && mergedMap.size >= MAX_CART_LINE_ITEMS) {
      return {
        ok: false,
        error: {
          code: 'MAX_ITEMS_EXCEEDED',
          itemId: canonicalId,
          maxAllowed: MAX_CART_LINE_ITEMS,
        },
      };
    }

    const currentSkuQty = Array.from(mergedMap.values())
      .filter((entry) => entry.itemId === canonicalId)
      .reduce((sum, entry) => sum + entry.quantity, 0);
    const projectedSkuQty = currentSkuQty + line.quantity;

    if (projectedSkuQty > MAX_ITEM_QUANTITY_CAP) {
      return {
        ok: false,
        error: {
          code: 'MAX_QUANTITY_EXCEEDED',
          itemId: canonicalId,
          maxAllowed: MAX_ITEM_QUANTITY_CAP,
        },
      };
    }

    const maxSkuCap = getMaxAllowedQtyForItem(catalogMatch);
    if (catalogMatch && projectedSkuQty > maxSkuCap) {
      return {
        ok: false,
        error: {
          code: 'INSUFFICIENT_STOCK',
          itemId: canonicalId,
          maxAllowed: maxSkuCap,
        },
      };
    }

    if (existing) {
      existing.quantity += line.quantity;
    } else {
      mergedMap.set(cartKey, {
        cartKey,
        itemId: canonicalId,
        name: catalogMatch?.name || line.name,
        nameAr: catalogMatch?.nameAr || line.nameAr,
        nameEn: catalogMatch?.nameEn,
        price: unitPrice,
        basePrice,
        customizationTotal: customTotal,
        customizations,
        imageUrl: catalogMatch?.imageUrl || line.imageUrl,
        quantity: line.quantity,
        note: cleanNote,
        temp: parsedTemp,
      });
    }
  }

  return { ok: true, cart: Array.from(mergedMap.values()) };
}
