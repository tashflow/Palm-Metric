import {
  CategoryItem,
  CoffeeOptionsSettings,
  DEFAULT_COFFEE_OPTIONS,
  InventoryReconciliationStatus,
  MenuItem,
  MilkOption,
  OrderLineItem,
  OrderRequest,
  OrderRequestItemInput,
  PricingConfigSettings,
  PricingValidationIssue,
  ProductCustomization,
  SelectedCustomizationOption,
  StockRestorationResolutionState,
  VALIDATION_LIMITS,
  VerifiedOrderLineItem,
  VerifiedPricingBreakdown,
} from '../types';
import { getCustomerIdentityASkuEntry } from './catalogRegistry';
import { getMilkExtraPrice, resolveItemModifiers } from './modifiers';

export const HALALAS_PER_SAR = 100;
export const AUTHORITATIVE_PRICING_VERSION = 2;
export const MAX_ORDER_AMOUNT_SAR = 100000;
export const MAX_ORDER_AMOUNT_HALALAS = MAX_ORDER_AMOUNT_SAR * HALALAS_PER_SAR;

export function sarToHalalasStrict(
  rawAmount: unknown,
  maxSar: number = MAX_ORDER_AMOUNT_SAR
): number | null {
  if (typeof rawAmount !== 'number' || !Number.isFinite(rawAmount) || rawAmount < 0) {
    return null;
  }
  const halalas = Math.round(rawAmount * HALALAS_PER_SAR);
  if (!Number.isSafeInteger(halalas) || halalas > maxSar * HALALAS_PER_SAR) {
    return null;
  }
  return halalas;
}

export function halalasToSar(halalas: number): number {
  if (!Number.isFinite(halalas)) return 0;
  return Math.round(halalas) / HALALAS_PER_SAR;
}

const DISALLOWED_STOCK_STATUSES = new Set([
  'out_of_stock',
  'outofstock',
  'unavailable',
  'sold_out',
  'soldout',
  'disabled',
]);

const ALLOWED_POSITIVE_STOCK_STATUSES = new Set([
  'in_stock',
  'instock',
  'available',
]);

type ParsedStockInt =
  | { state: 'absent' }
  | { state: 'valid'; value: number }
  | { state: 'invalid'; reason: string };

function parseStrictStockInt(raw: unknown, fieldName: string): ParsedStockInt {
  if (raw === undefined) {
    return { state: 'absent' };
  }
  if (
    typeof raw !== 'number' ||
    !Number.isFinite(raw) ||
    !Number.isSafeInteger(raw) ||
    raw < 0 ||
    raw > VALIDATION_LIMITS.menuItem.stockQuantityMax
  ) {
    return {
      state: 'invalid',
      reason: `Field "${fieldName}" must be a whole integer between 0 and ${VALIDATION_LIMITS.menuItem.stockQuantityMax}.`,
    };
  }
  return { state: 'valid', value: raw };
}

export interface MenuStockValidationResult {
  available: boolean;
  blockingCode?: 'OUT_OF_STOCK' | 'INVALID_STOCK';
  blockingMessageEn?: string;
  blockingMessageAr?: string;
  managedStock: number | null;
  updatesStockQuantity: boolean;
  updatesStockCount: boolean;
}

export function validateMenuStock(item: MenuItem): MenuStockValidationResult {
  const qtyParsed = parseStrictStockInt((item as unknown as Record<string, unknown>).stockQuantity, 'stockQuantity');
  const countParsed = parseStrictStockInt((item as unknown as Record<string, unknown>).stockCount, 'stockCount');

  if (qtyParsed.state === 'invalid') {
    return {
      available: false,
      blockingCode: 'INVALID_STOCK',
      blockingMessageEn: `Product "${item.name || item.id}" has an invalid stockQuantity value. ${qtyParsed.reason}`,
      blockingMessageAr: `قيمة المخزون (stockQuantity) للصنف "${item.nameAr || item.name || item.id}" غير صالحة.`,
      managedStock: null,
      updatesStockQuantity: false,
      updatesStockCount: false,
    };
  }

  if (countParsed.state === 'invalid') {
    return {
      available: false,
      blockingCode: 'INVALID_STOCK',
      blockingMessageEn: `Product "${item.name || item.id}" has an invalid stockCount value. ${countParsed.reason}`,
      blockingMessageAr: `قيمة المخزون (stockCount) للصنف "${item.nameAr || item.name || item.id}" غير صالحة.`,
      managedStock: null,
      updatesStockQuantity: false,
      updatesStockCount: false,
    };
  }

  if (
    qtyParsed.state === 'valid' &&
    countParsed.state === 'valid' &&
    qtyParsed.value !== countParsed.value
  ) {
    return {
      available: false,
      blockingCode: 'INVALID_STOCK',
      blockingMessageEn: `Product "${item.name || item.id}" has conflicting stockQuantity (${qtyParsed.value}) and stockCount (${countParsed.value}) values.`,
      blockingMessageAr: `يوجد تعارض بين قيمتي المخزون (stockQuantity و stockCount) للصنف "${item.nameAr || item.name || item.id}".`,
      managedStock: null,
      updatesStockQuantity: false,
      updatesStockCount: false,
    };
  }

  const managedStock =
    qtyParsed.state === 'valid'
      ? qtyParsed.value
      : countParsed.state === 'valid'
      ? countParsed.value
      : null;
  const updatesStockQuantity = qtyParsed.state === 'valid';
  const updatesStockCount = countParsed.state === 'valid';

  // Fail closed on missing/non-boolean canonical availability flags
  if (typeof item.inStock !== 'boolean') {
    return {
      available: false,
      blockingCode: 'INVALID_STOCK',
      blockingMessageEn: `Product "${item.name || item.id}" is missing a valid boolean inStock flag.`,
      blockingMessageAr: `حالة التوفر (inStock) للصنف "${item.nameAr || item.name || item.id}" غير صالحة.`,
      managedStock,
      updatesStockQuantity,
      updatesStockCount,
    };
  }

  if (
    (item.outOfStock !== undefined && typeof item.outOfStock !== 'boolean') ||
    (item.isAvailable !== undefined && typeof item.isAvailable !== 'boolean') ||
    (item.available !== undefined && typeof item.available !== 'boolean')
  ) {
    return {
      available: false,
      blockingCode: 'INVALID_STOCK',
      blockingMessageEn: `Product "${item.name || item.id}" has an invalid availability flag type.`,
      blockingMessageAr: `إحدى علامات التوفر للصنف "${item.nameAr || item.name || item.id}" غير صالحة.`,
      managedStock,
      updatesStockQuantity,
      updatesStockCount,
    };
  }

  // Non-canonical stockStatus must never grant availability, and invalid/unavailable values fail closed
  const rawStockStatus = (item as unknown as Record<string, unknown>).stockStatus;
  if (rawStockStatus !== undefined) {
    if (typeof rawStockStatus !== 'string') {
      return {
        available: false,
        blockingCode: 'INVALID_STOCK',
        blockingMessageEn: `Product "${item.name || item.id}" has a non-string stockStatus value.`,
        blockingMessageAr: `حالة المخزون (stockStatus) للصنف "${item.nameAr || item.name || item.id}" غير صالحة.`,
        managedStock,
        updatesStockQuantity,
        updatesStockCount,
      };
    }
    const normalizedStatus = rawStockStatus.trim().toLowerCase();
    if (DISALLOWED_STOCK_STATUSES.has(normalizedStatus)) {
      return {
        available: false,
        blockingCode: 'OUT_OF_STOCK',
        blockingMessageEn: `Product "${item.name || item.id}" is marked "${rawStockStatus.trim()}" and cannot be ordered.`,
        blockingMessageAr: `الصنف "${item.nameAr || item.name || item.id}" غير متوفر حالياً في المخزون.`,
        managedStock,
        updatesStockQuantity,
        updatesStockCount,
      };
    }
    if (!ALLOWED_POSITIVE_STOCK_STATUSES.has(normalizedStatus)) {
      return {
        available: false,
        blockingCode: 'INVALID_STOCK',
        blockingMessageEn: `Product "${item.name || item.id}" has an unrecognized stockStatus "${rawStockStatus.trim()}".`,
        blockingMessageAr: `حالة المخزون "${rawStockStatus.trim()}" للصنف "${item.nameAr || item.name || item.id}" غير معروفة.`,
        managedStock,
        updatesStockQuantity,
        updatesStockCount,
      };
    }
  }

  if (
    item.inStock !== true ||
    item.outOfStock === true ||
    item.isAvailable === false ||
    item.available === false
  ) {
    return {
      available: false,
      blockingCode: 'OUT_OF_STOCK',
      blockingMessageEn: `Product "${item.name}" is currently marked out of stock or unavailable.`,
      blockingMessageAr: `الصنف "${item.nameAr || item.name}" غير متوفر حالياً في المخزون.`,
      managedStock,
      updatesStockQuantity,
      updatesStockCount,
    };
  }

  if (managedStock !== null && managedStock <= 0) {
    return {
      available: false,
      managedStock: 0,
      updatesStockQuantity,
      updatesStockCount,
    };
  }

  return {
    available: true,
    managedStock,
    updatesStockQuantity,
    updatesStockCount,
  };
}

export function isMenuItemAvailableForOrder(item: MenuItem): boolean {
  return validateMenuStock(item).available;
}

export interface AuthoritativeCatalogContext {
  menuById: Map<string, MenuItem> | Record<string, MenuItem>;
  customizationsByProductId?:
    | Map<string, ProductCustomization>
    | Record<string, ProductCustomization>;
  categories?: CategoryItem[];
  coffeeOptions?: CoffeeOptionsSettings;
  pricingConfig?: PricingConfigSettings | null;
}

export interface AuthoritativeVerificationResult {
  ok: boolean;
  blockingIssues: PricingValidationIssue[];
  warnings: PricingValidationIssue[];
  verifiedItems: VerifiedOrderLineItem[];
  breakdown: VerifiedPricingBreakdown;
}

function getFromMapOrRecord<T>(
  source: Map<string, T> | Record<string, T> | undefined,
  key: string
): T | undefined {
  if (!source || !key) return undefined;
  if (source instanceof Map) return source.get(key);
  return Object.prototype.hasOwnProperty.call(source, key) ? source[key] : undefined;
}

const LEGACY_MILK_GROUP_ID = 'legacy-milk';

interface ExtractedRequestedCustomizations {
  pairs: { groupId: string; optionId: string }[];
  hasMalformedLegacyMilk: boolean;
  hasMalformedCustomization: boolean;
}

function extractRequestedCustomizations(
  itemInput: OrderRequestItemInput
): ExtractedRequestedCustomizations {
  const pairs: { groupId: string; optionId: string }[] = [];
  const seenPairs = new Set<string>();
  let hasMalformedLegacyMilk = false;
  let hasMalformedCustomization = false;

  const pushUniquePair = (groupId: string, optionId: string) => {
    const key = `${groupId}\0${optionId}`;
    if (!seenPairs.has(key)) {
      seenPairs.add(key);
      pairs.push({ groupId, optionId });
    }
  };

  if (Array.isArray(itemInput.selectedCustomizations)) {
    for (const sel of itemInput.selectedCustomizations) {
      if (!sel || typeof sel !== 'object') {
        hasMalformedCustomization = true;
        continue;
      }
      const groupId = typeof sel.groupId === 'string' ? sel.groupId.trim() : '';
      const optionId = typeof sel.optionId === 'string' ? sel.optionId.trim() : '';
      if (groupId === LEGACY_MILK_GROUP_ID && !optionId) {
        hasMalformedLegacyMilk = true;
        continue;
      }
      if (!groupId || !optionId) {
        hasMalformedCustomization = true;
        continue;
      }
      pushUniquePair(groupId, optionId);
    }
  }
  if (
    itemInput.selectedByGroup &&
    typeof itemInput.selectedByGroup === 'object' &&
    !Array.isArray(itemInput.selectedByGroup)
  ) {
    for (const [rawGroupId, optionIds] of Object.entries(itemInput.selectedByGroup)) {
      const groupId = rawGroupId.trim();
      if (!groupId || !Array.isArray(optionIds)) {
        if (groupId === LEGACY_MILK_GROUP_ID) {
          hasMalformedLegacyMilk = true;
        } else {
          hasMalformedCustomization = true;
        }
        continue;
      }
      for (const rawOptionId of optionIds) {
        const optionId = typeof rawOptionId === 'string' ? rawOptionId.trim() : '';
        if (groupId === LEGACY_MILK_GROUP_ID && !optionId) {
          hasMalformedLegacyMilk = true;
          continue;
        }
        if (!optionId) {
          hasMalformedCustomization = true;
          continue;
        }
        pushUniquePair(groupId, optionId);
      }
    }
  }
  return { pairs, hasMalformedLegacyMilk, hasMalformedCustomization };
}

function formatCustomSummary(
  selectedCustomizations?: SelectedCustomizationOption[]
): string {
  if (!selectedCustomizations || selectedCustomizations.length === 0) return '';
  return selectedCustomizations
    .map((c) => c.optionName || c.optionNameAr || c.optionId)
    .filter(Boolean)
    .join(', ');
}

export function verifyAndPriceOrderRequest(
  request: Pick<OrderRequest, 'items' | 'clientEstimatedTotal'> &
    Partial<Pick<OrderRequest, 'notes' | 'orderNote'>>,
  catalog: AuthoritativeCatalogContext,
  verifiedAtIso = new Date().toISOString()
): AuthoritativeVerificationResult {
  const blockingIssues: PricingValidationIssue[] = [];
  const warnings: PricingValidationIssue[] = [];
  const verifiedItems: VerifiedOrderLineItem[] = [];

  const categories = catalog.categories ?? [];
  const coffeeOptions = catalog.coffeeOptions ?? DEFAULT_COFFEE_OPTIONS;
  const rawItems = Array.isArray(request.items) ? request.items : [];

  const maxOrderNotesLen = VALIDATION_LIMITS.orderRequest.notesMaxLength;
  const rawOrderNotesVal = (request as { notes?: unknown }).notes;
  const rawOrderNoteAliasVal = (request as { orderNote?: unknown }).orderNote;
  const trimmedOrderNotes =
    typeof rawOrderNotesVal === 'string' ? rawOrderNotesVal.trim() : '';
  const trimmedOrderNoteAlias =
    typeof rawOrderNoteAliasVal === 'string' ? rawOrderNoteAliasVal.trim() : '';

  const nonStringOrderNotes =
    (rawOrderNotesVal !== undefined && rawOrderNotesVal !== null && typeof rawOrderNotesVal !== 'string') ||
    (rawOrderNoteAliasVal !== undefined && rawOrderNoteAliasVal !== null && typeof rawOrderNoteAliasVal !== 'string');
  const orderNotesTooLong =
    (typeof rawOrderNotesVal === 'string' &&
      (rawOrderNotesVal.length > maxOrderNotesLen || trimmedOrderNotes.length > maxOrderNotesLen)) ||
    (typeof rawOrderNoteAliasVal === 'string' &&
      (rawOrderNoteAliasVal.length > maxOrderNotesLen ||
        trimmedOrderNoteAlias.length > maxOrderNotesLen));

  let combinedOrderNotesTooLong = false;
  if (
    trimmedOrderNotes &&
    trimmedOrderNoteAlias &&
    trimmedOrderNotes !== trimmedOrderNoteAlias &&
    !trimmedOrderNotes.includes(trimmedOrderNoteAlias) &&
    !trimmedOrderNoteAlias.includes(trimmedOrderNotes)
  ) {
    combinedOrderNotesTooLong =
      `${trimmedOrderNotes} · ${trimmedOrderNoteAlias}`.length > maxOrderNotesLen;
  }

  if (nonStringOrderNotes || orderNotesTooLong || combinedOrderNotesTooLong) {
    blockingIssues.push({
      code: 'ORDER_NOTES_TOO_LONG',
      severity: 'error',
      en: nonStringOrderNotes
        ? 'Order notes must be plain text.'
        : `Order notes exceed the ${maxOrderNotesLen}-character limit.`,
      ar: nonStringOrderNotes
        ? 'يجب أن تكون ملاحظات الطلب نصية.'
        : `ملاحظات الطلب تتجاوز الحد الأقصى المسموح (${maxOrderNotesLen} حرفاً).`,
    });
  }

  if (rawItems.length === 0) {
    blockingIssues.push({
      code: 'EMPTY_ITEMS',
      severity: 'error',
      en: 'Order request contains no requested products.',
      ar: 'لا يحتوي طلب العميل على أي أصناف.',
    });
  } else if (rawItems.length > VALIDATION_LIMITS.orderRequest.maxItems) {
    blockingIssues.push({
      code: 'TOO_MANY_ITEMS',
      severity: 'error',
      en: `Order request exceeds the maximum of ${VALIDATION_LIMITS.orderRequest.maxItems} line items.`,
      ar: `يتجاوز الطلب الحد الأقصى البالغ ${VALIDATION_LIMITS.orderRequest.maxItems} أصناف.`,
    });
  }

  let subtotalHalalas = 0;
  let clientSubmittedSumHalalas = 0;
  let hasAnyClientSubmittedLinePrice = false;
  const requestedStockByItemId = new Map<string, number>();

  for (const itemInput of rawItems.slice(0, VALIDATION_LIMITS.orderRequest.maxItems)) {
    const resolvedItemId = (itemInput.itemId || itemInput.productId || '').trim();
    const displayFallbackName = itemInput.name?.trim() || resolvedItemId || 'Unknown Item';

    if (!resolvedItemId) {
      blockingIssues.push({
        code: 'UNKNOWN_PRODUCT',
        severity: 'error',
        itemName: displayFallbackName,
        en: 'A requested item is missing its catalog product ID.',
        ar: 'أحد الأصناف المطلوبة يفتقد معرّف المنتج.',
      });
      continue;
    }

    const rawQty = (itemInput as { quantity?: unknown }).quantity;
    if (
      typeof rawQty !== 'number' ||
      !Number.isSafeInteger(rawQty) ||
      rawQty < 1 ||
      rawQty > VALIDATION_LIMITS.orderRequest.maxQuantityPerItem
    ) {
      blockingIssues.push({
        code: 'INVALID_QUANTITY',
        severity: 'error',
        itemId: resolvedItemId,
        itemName: displayFallbackName,
        en: `Invalid quantity (${String(rawQty)}) for "${displayFallbackName}". Must be a whole integer 1–${VALIDATION_LIMITS.orderRequest.maxQuantityPerItem}.`,
        ar: `الكمية غير صالحة (${String(rawQty)}) للصنف "${displayFallbackName}". يجب أن تكون عدداً صحيحاً من 1 إلى ${VALIDATION_LIMITS.orderRequest.maxQuantityPerItem}.`,
      });
      continue;
    }

    const rawSpecialVal = (itemInput as { specialInstructions?: unknown }).specialInstructions;
    const maxSpecialLen = VALIDATION_LIMITS.productCustomization.specialInstructionsMaxLength;
    if (rawSpecialVal !== undefined && rawSpecialVal !== null && typeof rawSpecialVal !== 'string') {
      blockingIssues.push({
        code: 'SPECIAL_INSTRUCTIONS_TOO_LONG',
        severity: 'error',
        itemId: resolvedItemId,
        itemName: displayFallbackName,
        en: `Special instructions for "${displayFallbackName}" must be text.`,
        ar: `الملاحظات الخاصة للصنف "${displayFallbackName}" يجب أن تكون نصية.`,
      });
    } else if (
      typeof rawSpecialVal === 'string' &&
      (rawSpecialVal.length > maxSpecialLen || rawSpecialVal.trim().length > maxSpecialLen)
    ) {
      blockingIssues.push({
        code: 'SPECIAL_INSTRUCTIONS_TOO_LONG',
        severity: 'error',
        itemId: resolvedItemId,
        itemName: displayFallbackName,
        en: `Special instructions for "${displayFallbackName}" exceed the ${maxSpecialLen}-character limit (${rawSpecialVal.trim().length} chars).`,
        ar: `الملاحظات الخاصة للصنف "${displayFallbackName}" تتجاوز الحد الأقصى (${maxSpecialLen} حرفاً).`,
      });
    }

    const menuDoc = getFromMapOrRecord(catalog.menuById, resolvedItemId);
    if (!menuDoc) {
      const recognizedIdentityASku = getCustomerIdentityASkuEntry(resolvedItemId);
      blockingIssues.push({
        code: 'UNKNOWN_PRODUCT',
        severity: 'error',
        itemId: resolvedItemId,
        itemName: displayFallbackName,
        en: recognizedIdentityASku
          ? `Product "${displayFallbackName}" (${resolvedItemId}, ${recognizedIdentityASku.category}) is not configured with an authoritative price in Admin /menu catalog yet.`
          : `Product "${displayFallbackName}" (${resolvedItemId}) does not exist in Admin menu catalog.`,
        ar: recognizedIdentityASku
          ? `الصنف "${displayFallbackName}" (${resolvedItemId}) غير مضاف بسعر معتمد في كتالوج /menu بالإدارة حتى الآن.`
          : `الصنف "${displayFallbackName}" غير موجود في قائمة الإدارة الحالية.`,
      });
      continue;
    }

    const stockValidation = validateMenuStock(menuDoc);
    if (stockValidation.blockingCode) {
      blockingIssues.push({
        code: stockValidation.blockingCode,
        severity: 'error',
        itemId: menuDoc.id,
        itemName: menuDoc.name,
        en:
          stockValidation.blockingMessageEn ||
          `Product "${menuDoc.name}" is currently marked out of stock or unavailable.`,
        ar:
          stockValidation.blockingMessageAr ||
          `الصنف "${menuDoc.nameAr || menuDoc.name}" غير متوفر حالياً في المخزون.`,
      });
    }

    const totalQtyForProduct =
      (requestedStockByItemId.get(menuDoc.id) ?? 0) + itemInput.quantity;
    requestedStockByItemId.set(menuDoc.id, totalQtyForProduct);

    const availableStockNum = stockValidation.managedStock;
    if (availableStockNum !== null && totalQtyForProduct > availableStockNum) {
      blockingIssues.push({
        code: 'INSUFFICIENT_STOCK',
        severity: 'error',
        itemId: menuDoc.id,
        itemName: menuDoc.name,
        en: `Requested quantity (${totalQtyForProduct}) for "${menuDoc.name}" exceeds available stock (${availableStockNum}).`,
        ar: `الكمية المطلوبة (${totalQtyForProduct}) للصنف "${menuDoc.nameAr || menuDoc.name}" تتجاوز المخزون المتاح (${availableStockNum}).`,
      });
    }

    const basePriceHalalas = sarToHalalasStrict(
      menuDoc.price,
      VALIDATION_LIMITS.menuItem.priceMax
    );
    if (basePriceHalalas === null) {
      blockingIssues.push({
        code: 'INVALID_CATALOG_PRICE',
        severity: 'error',
        itemId: menuDoc.id,
        itemName: menuDoc.name,
        en: `Catalog base price for "${menuDoc.name}" is missing or invalid.`,
        ar: `السعر الأساسي للصنف "${menuDoc.nameAr || menuDoc.name}" غير صالح في الكتالوج.`,
      });
      continue;
    }

    const customConfig = getFromMapOrRecord(
      catalog.customizationsByProductId,
      menuDoc.id
    );
    const {
      pairs: requestedCustomPairs,
      hasMalformedLegacyMilk,
      hasMalformedCustomization,
    } = extractRequestedCustomizations(itemInput);
    if (
      requestedCustomPairs.length >
      VALIDATION_LIMITS.orderRequest.maxSelectedCustomizationsPerItem
    ) {
      blockingIssues.push({
        code: 'MAX_SELECTIONS_EXCEEDED',
        severity: 'error',
        itemId: menuDoc.id,
        itemName: menuDoc.name,
        en: `"${menuDoc.name}" exceeds the maximum of ${VALIDATION_LIMITS.orderRequest.maxSelectedCustomizationsPerItem} customization selections per item.`,
        ar: `الصنف "${menuDoc.nameAr || menuDoc.name}" يتجاوز الحد الأقصى البالغ ${VALIDATION_LIMITS.orderRequest.maxSelectedCustomizationsPerItem} تخصيصات.`,
      });
    }
    const authoritativeCustomizations: SelectedCustomizationOption[] = [];
    let customizationHalalas = 0;
    let resolvedLegacyMilkOption: MilkOption | undefined;

    if (customConfig && customConfig.enabled) {
      if (hasMalformedCustomization) {
        blockingIssues.push({
          code: 'INVALID_OR_DISABLED_OPTION',
          severity: 'error',
          itemId: menuDoc.id,
          itemName: menuDoc.name,
          en: `Customization selections on "${menuDoc.name}" contain an invalid or empty identifier.`,
          ar: `اختيارات التخصيص للصنف "${menuDoc.nameAr || menuDoc.name}" تحتوي على معرّف غير صالح.`,
        });
      }
      if (
        customConfig.allowSpecialInstructions === false &&
        itemInput.specialInstructions &&
        itemInput.specialInstructions.trim().length > 0
      ) {
        blockingIssues.push({
          code: 'SPECIAL_INSTRUCTIONS_DISABLED',
          severity: 'error',
          itemId: menuDoc.id,
          itemName: menuDoc.name,
          en: `Special instructions are disabled for "${menuDoc.name}".`,
          ar: `الملاحظات الخاصة غير مفعلة للصنف "${menuDoc.nameAr || menuDoc.name}".`,
        });
      }

      const groupById = new Map(customConfig.groups.map((g) => [g.id, g]));
      const chosenOptionIdsByGroup = new Map<string, Set<string>>();

      for (const pair of requestedCustomPairs) {
        const group = groupById.get(pair.groupId);
        if (!group || !group.enabled) {
          blockingIssues.push({
            code: 'INVALID_OR_DISABLED_GROUP',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `Customization group "${pair.groupId}" on "${menuDoc.name}" is invalid or disabled.`,
            ar: `مجموعة التخصيص "${pair.groupId}" للصنف "${menuDoc.nameAr || menuDoc.name}" غير صالحة أو معطلة.`,
          });
          continue;
        }
        const opt = group.options.find((o) => o.id === pair.optionId);
        if (!opt || !opt.enabled) {
          blockingIssues.push({
            code: 'INVALID_OR_DISABLED_OPTION',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `Customization option "${pair.optionId}" in "${group.name}" on "${menuDoc.name}" is invalid or disabled.`,
            ar: `الخيار "${pair.optionId}" في "${group.nameAr || group.name}" غير متاح أو معطل.`,
          });
          continue;
        }
        const chosenSet = chosenOptionIdsByGroup.get(group.id) ?? new Set<string>();
        chosenSet.add(opt.id);
        chosenOptionIdsByGroup.set(group.id, chosenSet);
      }

      const sortedEnabledGroups = [...customConfig.groups]
        .filter((g) => g.enabled)
        .sort((a, b) => a.displayOrder - b.displayOrder);

      for (const group of sortedEnabledGroups) {
        const enabledOptions = [...group.options]
          .filter((o) => o.enabled)
          .sort((a, b) => a.displayOrder - b.displayOrder);

        const minReq = group.required ? Math.max(1, group.minSelections) : group.minSelections;
        const maxAllowed = group.type === 'single' ? 1 : Math.max(1, group.maxSelections);

        if (group.required && enabledOptions.length < minReq) {
          blockingIssues.push({
            code: 'BROKEN_REQUIRED_GROUP',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `Required group "${group.name}" on "${menuDoc.name}" has insufficient enabled options.`,
            ar: `المجموعة الإلزامية "${group.nameAr || group.name}" لا تحتوي على خيارات مفعلة كافية.`,
          });
          continue;
        }

        const chosenSet = chosenOptionIdsByGroup.get(group.id) ?? new Set<string>();
        if (chosenSet.size < minReq) {
          blockingIssues.push({
            code: 'REQUIRED_GROUP_MISSING',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `"${menuDoc.name}" requires at least ${minReq} selection(s) in "${group.name}".`,
            ar: `الصنف "${menuDoc.nameAr || menuDoc.name}" يتطلب ${minReq} اختيار(ات) على الأقل في "${group.nameAr || group.name}".`,
          });
          continue;
        }

        if (chosenSet.size > maxAllowed) {
          blockingIssues.push({
            code: 'MAX_SELECTIONS_EXCEEDED',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `"${menuDoc.name}" allows at most ${maxAllowed} selection(s) in "${group.name}".`,
            ar: `الصنف "${menuDoc.nameAr || menuDoc.name}" يسمح بـ ${maxAllowed} اختيار(ات) كحد أقصى في "${group.nameAr || group.name}".`,
          });
          continue;
        }

        for (const opt of enabledOptions) {
          if (!chosenSet.has(opt.id)) continue;
          const optPriceHalalas = sarToHalalasStrict(
            opt.additionalPrice,
            VALIDATION_LIMITS.productCustomization.maxAdditionalPrice
          );
          if (optPriceHalalas === null) {
            blockingIssues.push({
              code: 'INVALID_CATALOG_PRICE',
              severity: 'error',
              itemId: menuDoc.id,
              itemName: menuDoc.name,
              en: `Customization option "${opt.name}" on "${menuDoc.name}" has invalid catalog price.`,
              ar: `سعر الخيار "${opt.nameAr || opt.name}" غير صالح.`,
            });
            continue;
          }
          customizationHalalas += optPriceHalalas;
          authoritativeCustomizations.push({
            groupId: group.id,
            groupName: group.name,
            groupNameAr: group.nameAr,
            optionId: opt.id,
            optionName: opt.name,
            optionNameAr: opt.nameAr,
            additionalPrice: halalasToSar(optPriceHalalas),
          });
        }
      }
    } else {
      // Customizations doc is absent or disabled:
      // 1. Non-legacy customizations remain blocked.
      const legacyMilkPairs = requestedCustomPairs.filter(
        (pair) => pair.groupId === LEGACY_MILK_GROUP_ID
      );
      const nonLegacyPairs = requestedCustomPairs.filter(
        (pair) => pair.groupId !== LEGACY_MILK_GROUP_ID
      );

      if (nonLegacyPairs.length > 0 || hasMalformedCustomization) {
        blockingIssues.push({
          code: 'CUSTOMIZATIONS_DISABLED',
          severity: 'error',
          itemId: menuDoc.id,
          itemName: menuDoc.name,
          en: `Product customizations are currently disabled or invalid for "${menuDoc.name}".`,
          ar: `التخصيصات الإضافية معطلة حالياً أو غير صالحة للصنف "${menuDoc.nameAr || menuDoc.name}".`,
        });
      }

      // 2. Validate legacy-milk selection ('regular' | 'coconut') and reconcile with milkOption
      const rawMilkOption = (itemInput as { milkOption?: unknown }).milkOption;
      let explicitMilkOption: MilkOption | undefined;
      let hasInvalidMilkValue = false;

      if (rawMilkOption !== undefined) {
        if (
          rawMilkOption === 'none' ||
          rawMilkOption === 'regular' ||
          rawMilkOption === 'coconut'
        ) {
          explicitMilkOption = rawMilkOption;
        } else {
          hasInvalidMilkValue = true;
          blockingIssues.push({
            code: 'INVALID_MODIFIER',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `Unsupported milkOption "${String(rawMilkOption)}" for "${menuDoc.name}".`,
            ar: `قيمة الحليب "${String(rawMilkOption)}" غير مدعومة للصنف "${menuDoc.nameAr || menuDoc.name}".`,
          });
        }
      }

      let legacyNormalizedMilk: 'regular' | 'coconut' | undefined;
      if (hasMalformedLegacyMilk) {
        hasInvalidMilkValue = true;
        blockingIssues.push({
          code: 'INVALID_MODIFIER',
          severity: 'error',
          itemId: menuDoc.id,
          itemName: menuDoc.name,
          en: `Malformed legacy-milk customization selection for "${menuDoc.name}".`,
          ar: `اختيار الحليب التقليدي غير صالح للصنف "${menuDoc.nameAr || menuDoc.name}".`,
        });
      } else if (legacyMilkPairs.length > 0) {
        const validLegacyValues = new Set<'regular' | 'coconut'>();
        let unsupportedLegacyOpt: string | undefined;

        for (const pair of legacyMilkPairs) {
          if (pair.optionId === 'regular' || pair.optionId === 'coconut') {
            validLegacyValues.add(pair.optionId);
          } else {
            unsupportedLegacyOpt = pair.optionId;
          }
        }

        if (unsupportedLegacyOpt !== undefined) {
          hasInvalidMilkValue = true;
          blockingIssues.push({
            code: 'INVALID_MODIFIER',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `Unsupported legacy-milk option "${unsupportedLegacyOpt}" for "${menuDoc.name}". Only "regular" and "coconut" are accepted.`,
            ar: `خيار الحليب "${unsupportedLegacyOpt}" غير مدعوم للصنف "${menuDoc.nameAr || menuDoc.name}". المتاح فقط الحليب العادي أو حليب جوز الهند.`,
          });
        } else if (validLegacyValues.size > 1) {
          hasInvalidMilkValue = true;
          blockingIssues.push({
            code: 'INVALID_MODIFIER',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `Conflicting legacy-milk selections provided for "${menuDoc.name}".`,
            ar: `توجد اختيارات متعارضة للحليب التقليدي للصنف "${menuDoc.nameAr || menuDoc.name}".`,
          });
        } else if (validLegacyValues.size === 1) {
          legacyNormalizedMilk = Array.from(validLegacyValues)[0];
        }
      }

      if (
        !hasInvalidMilkValue &&
        explicitMilkOption !== undefined &&
        legacyNormalizedMilk !== undefined &&
        explicitMilkOption !== legacyNormalizedMilk
      ) {
        hasInvalidMilkValue = true;
        blockingIssues.push({
          code: 'INVALID_MODIFIER',
          severity: 'error',
          itemId: menuDoc.id,
          itemName: menuDoc.name,
          en: `Conflicting milkOption ("${explicitMilkOption}") and legacy-milk ("${legacyNormalizedMilk}") selections for "${menuDoc.name}".`,
          ar: `تعارض بين قيمة الحليب وخيار الحليب التقليدي للصنف "${menuDoc.nameAr || menuDoc.name}".`,
        });
      }

      resolvedLegacyMilkOption = !hasInvalidMilkValue
        ? legacyNormalizedMilk ?? explicitMilkOption
        : undefined;

      const resolvedMods = resolveItemModifiers(menuDoc, categories, coffeeOptions);
      if (itemInput.temperature && !resolvedMods.temperatureEnabled) {
        blockingIssues.push({
          code: 'INVALID_MODIFIER',
          severity: 'error',
          itemId: menuDoc.id,
          itemName: menuDoc.name,
          en: `Temperature selection is not enabled for "${menuDoc.name}".`,
          ar: `خيار درجة الحرارة غير مفعل للصنف "${menuDoc.nameAr || menuDoc.name}".`,
        });
      }
      if (
        resolvedLegacyMilkOption &&
        resolvedLegacyMilkOption !== 'none' &&
        !resolvedMods.milkEnabled
      ) {
        blockingIssues.push({
          code: 'INVALID_MODIFIER',
          severity: 'error',
          itemId: menuDoc.id,
          itemName: menuDoc.name,
          en: `Milk selection is not enabled for "${menuDoc.name}".`,
          ar: `خيار الحليب غير مفعل للصنف "${menuDoc.nameAr || menuDoc.name}".`,
        });
      } else if (resolvedMods.milkEnabled && resolvedLegacyMilkOption) {
        const milkExtraSar = getMilkExtraPrice(
          resolvedLegacyMilkOption,
          resolvedMods.coconutMilkPrice
        );
        const milkHalalas = sarToHalalasStrict(
          milkExtraSar,
          VALIDATION_LIMITS.menuItem.coconutMilkPriceMax
        );
        if (milkHalalas === null) {
          blockingIssues.push({
            code: 'INVALID_CATALOG_PRICE',
            severity: 'error',
            itemId: menuDoc.id,
            itemName: menuDoc.name,
            en: `Invalid coconut milk catalog charge for "${menuDoc.name}".`,
            ar: `رسوم حليب جوز الهند غير صالحة للصنف "${menuDoc.nameAr || menuDoc.name}".`,
          });
        } else {
          customizationHalalas += milkHalalas;
        }
      }
    }

    const unitPriceHalalas = basePriceHalalas + customizationHalalas;
    const lineTotalHalalas = unitPriceHalalas * itemInput.quantity;
    if (lineTotalHalalas > MAX_ORDER_AMOUNT_HALALAS) {
      blockingIssues.push({
        code: 'INVALID_CATALOG_PRICE',
        severity: 'error',
        itemId: menuDoc.id,
        itemName: menuDoc.name,
        en: `Line total for "${menuDoc.name}" exceeds maximum SAR order bound.`,
        ar: `إجمالي الصنف "${menuDoc.nameAr || menuDoc.name}" يتجاوز الحد الأقصى المسموح.`,
      });
      continue;
    }

    subtotalHalalas += lineTotalHalalas;

    const unitPriceSar = halalasToSar(unitPriceHalalas);
    const basePriceSar = halalasToSar(basePriceHalalas);
    const customizationTotalSar = halalasToSar(customizationHalalas);
    const lineTotalSar = halalasToSar(lineTotalHalalas);

    const submittedUnitRaw =
      typeof itemInput.submittedUnitPrice === 'number' &&
      Number.isFinite(itemInput.submittedUnitPrice)
        ? itemInput.submittedUnitPrice
        : typeof itemInput.price === 'number' && Number.isFinite(itemInput.price)
        ? itemInput.price
        : undefined;

    let priceAdjustedFromSubmitted = false;
    if (submittedUnitRaw !== undefined) {
      hasAnyClientSubmittedLinePrice = true;
      const submittedUnitHalalas = Math.round(submittedUnitRaw * HALALAS_PER_SAR);
      clientSubmittedSumHalalas += submittedUnitHalalas * itemInput.quantity;
      if (submittedUnitHalalas !== unitPriceHalalas) {
        priceAdjustedFromSubmitted = true;
      }
    }

    const rawSpecialTrimmed =
      typeof itemInput.specialInstructions === 'string'
        ? itemInput.specialInstructions.trim()
        : '';
    const trimmedSpecialInstructions = rawSpecialTrimmed || undefined;

    // Derive legacy milk fields safely from authoritative customizations or normalized legacy-milk selection
    let milkOption: MilkOption | undefined = customConfig?.enabled
      ? undefined
      : resolvedLegacyMilkOption;
    let milkExtraPrice: number | undefined =
      !customConfig?.enabled && milkOption === 'coconut' && customizationTotalSar > 0
        ? customizationTotalSar
        : undefined;

    if (authoritativeCustomizations.length > 0) {
      const milkSel = authoritativeCustomizations.find(
        (c) =>
          c.groupId === 'milk' ||
          /milk|حليب/i.test(`${c.groupId} ${c.groupName} ${c.optionName}`)
      );
      if (milkSel) {
        if (
          milkSel.optionId === 'coconut' ||
          /coconut|جوز\s*الهند/i.test(`${milkSel.optionName} ${milkSel.optionNameAr || ''}`)
        ) {
          milkOption = 'coconut';
          milkExtraPrice = milkSel.additionalPrice;
        } else if (
          milkSel.optionId === 'full-cream' ||
          milkSel.optionId === 'regular' ||
          /regular|full\s*cream|عادي|كامل/i.test(
            `${milkSel.optionName} ${milkSel.optionNameAr || ''}`
          )
        ) {
          milkOption = 'regular';
          milkExtraPrice = milkSel.additionalPrice;
        }
      }
    }

    const trimmedSelectedSizeId =
      typeof itemInput.selectedSizeId === 'string' && itemInput.selectedSizeId.trim()
        ? itemInput.selectedSizeId.trim().slice(0, 64)
        : undefined;

    const customSummary = formatCustomSummary(authoritativeCustomizations);
    const mergedNote = [itemInput.temperature, customSummary, trimmedSpecialInstructions]
      .filter(Boolean)
      .join(' · ')
      .slice(0, 240);

    const rawImage = typeof menuDoc.imageUrl === 'string' ? menuDoc.imageUrl.trim() : '';
    const safeImageUrl = rawImage.toLowerCase().startsWith('data:') ? '' : rawImage.slice(0, 512);

    verifiedItems.push({
      itemId: menuDoc.id,
      name: menuDoc.name,
      ...(menuDoc.nameAr ? { nameAr: menuDoc.nameAr } : {}),
      price: unitPriceSar,
      basePrice: basePriceSar,
      customizationTotal: customizationTotalSar,
      lineTotal: lineTotalSar,
      quantity: itemInput.quantity,
      inStockVerified: isMenuItemAvailableForOrder(menuDoc),
      ...(trimmedSelectedSizeId ? { selectedSizeId: trimmedSelectedSizeId } : {}),
      ...(milkOption ? { milkOption } : {}),
      ...(milkExtraPrice !== undefined ? { milkExtraPrice } : {}),
      ...(itemInput.temperature ? { temperature: itemInput.temperature } : {}),
      ...(authoritativeCustomizations.length > 0
        ? { selectedCustomizations: authoritativeCustomizations }
        : {}),
      ...(trimmedSpecialInstructions
        ? { specialInstructions: trimmedSpecialInstructions }
        : {}),
      ...(mergedNote ? { note: mergedNote } : {}),
      ...(safeImageUrl ? { imageUrl: safeImageUrl } : {}),
      ...(submittedUnitRaw !== undefined ? { submittedUnitPrice: submittedUnitRaw } : {}),
      ...(priceAdjustedFromSubmitted ? { priceAdjustedFromSubmitted: true } : {}),
    });
  }

  // Optional configured discount (never invented)
  let discountHalalas = 0;
  let appliedDiscountLabel: string | undefined;
  const cfg = catalog.pricingConfig;
  if (
    cfg?.discountEnabled === true &&
    typeof cfg.discountValue === 'number' &&
    Number.isFinite(cfg.discountValue) &&
    cfg.discountValue > 0 &&
    subtotalHalalas > 0
  ) {
    if (cfg.discountType === 'percent') {
      const pct = Math.min(100, Math.max(0, cfg.discountValue));
      discountHalalas = Math.round((subtotalHalalas * pct) / 100);
      appliedDiscountLabel = cfg.discountLabel || `${pct}%`;
    } else {
      const fixedHalalas = sarToHalalasStrict(cfg.discountValue);
      if (fixedHalalas !== null) {
        discountHalalas = Math.min(subtotalHalalas, fixedHalalas);
        appliedDiscountLabel = cfg.discountLabel || `${halalasToSar(discountHalalas)} SAR`;
      }
    }
  }

  const taxableBaseHalalas = Math.max(0, subtotalHalalas - discountHalalas);

  // Optional configured tax (never invented; default 0 unless explicitly configured)
  let taxHalalas = 0;
  let appliedTaxRatePercent: number | undefined;
  if (
    cfg?.taxEnabled === true &&
    typeof cfg.taxRatePercent === 'number' &&
    Number.isFinite(cfg.taxRatePercent) &&
    cfg.taxRatePercent > 0 &&
    cfg.taxRatePercent <= 100
  ) {
    taxHalalas = Math.round((taxableBaseHalalas * cfg.taxRatePercent) / 100);
    appliedTaxRatePercent = cfg.taxRatePercent;
  }

  const totalHalalas = Math.min(
    MAX_ORDER_AMOUNT_HALALAS,
    Math.max(0, taxableBaseHalalas + taxHalalas)
  );

  const clientSubmittedTotalSar =
    typeof request.clientEstimatedTotal === 'number' &&
    Number.isFinite(request.clientEstimatedTotal)
      ? Number(request.clientEstimatedTotal.toFixed(2))
      : hasAnyClientSubmittedLinePrice
      ? halalasToSar(clientSubmittedSumHalalas)
      : undefined;

  const clientSubmittedHalalas =
    clientSubmittedTotalSar !== undefined
      ? Math.round(clientSubmittedTotalSar * HALALAS_PER_SAR)
      : undefined;

  const clientPriceMismatch =
    clientSubmittedHalalas !== undefined && clientSubmittedHalalas !== totalHalalas;

  if (clientPriceMismatch) {
    warnings.push({
      code: 'CLIENT_PRICE_MISMATCH',
      severity: 'warning',
      en: `Client-submitted estimate (${halalasToSar(clientSubmittedHalalas!)} SAR) differs from Admin catalog total (${halalasToSar(totalHalalas)} SAR). Official order will strictly use Admin prices.`,
      ar: `الإجمالي المرسل من العميل (${halalasToSar(clientSubmittedHalalas!)} ﷼) يختلف عن السعر المعتمد في الإدارة (${halalasToSar(totalHalalas)} ﷼). سيتم اعتماد أسعار الإدارة فقط.`,
    });
  }

  return {
    ok: blockingIssues.length === 0 && verifiedItems.length > 0,
    blockingIssues,
    warnings,
    verifiedItems,
    breakdown: {
      currency: 'SAR',
      orderType: 'pickup',
      pricingVersion: AUTHORITATIVE_PRICING_VERSION,
      subtotalHalalas,
      discountHalalas,
      taxHalalas,
      totalHalalas,
      subtotalSar: halalasToSar(subtotalHalalas),
      discountSar: halalasToSar(discountHalalas),
      taxSar: halalasToSar(taxHalalas),
      totalSar: halalasToSar(totalHalalas),
      totalBillSar: halalasToSar(totalHalalas),
      ...(appliedDiscountLabel ? { appliedDiscountLabel } : {}),
      ...(appliedTaxRatePercent !== undefined ? { appliedTaxRatePercent } : {}),
      ...(clientSubmittedTotalSar !== undefined ? { clientSubmittedTotalSar } : {}),
      clientPriceMismatch,
      verifiedAtIso,
    },
  };
}

export interface StockDeductionPlan {
  itemId: string;
  requestedQty: number;
  initialStock: number;
  remainingStock: number;
  updatesStockQuantity: boolean;
  updatesStockCount: boolean;
}

export function extractManagedNumericStock(
  menuDoc: MenuItem
): { stock: number; updatesQuantity: boolean; updatesCount: boolean } | null {
  const check = validateMenuStock(menuDoc);
  if (check.blockingCode === 'INVALID_STOCK' || check.managedStock === null) {
    return null;
  }
  return {
    stock: check.managedStock,
    updatesQuantity: check.updatesStockQuantity,
    updatesCount: check.updatesStockCount,
  };
}

export function computeStockDeductionPlans(
  items: OrderRequestItemInput[],
  catalog: AuthoritativeCatalogContext
): StockDeductionPlan[] {
  if (!Array.isArray(items) || items.length === 0 || items.length > VALIDATION_LIMITS.orderRequest.maxItems) {
    throw new Error(
      `Invalid order item count (${Array.isArray(items) ? items.length : 0}) for stock deduction plan; expected 1–${VALIDATION_LIMITS.orderRequest.maxItems}.`
    );
  }
  const aggregated = new Map<string, number>();
  for (const item of items) {
    const id = (item.itemId || item.productId || '').trim();
    const rawQty = (item as { quantity?: unknown }).quantity;
    if (
      !id ||
      typeof rawQty !== 'number' ||
      !Number.isSafeInteger(rawQty) ||
      rawQty < 1 ||
      rawQty > VALIDATION_LIMITS.orderRequest.maxQuantityPerItem
    ) {
      throw new Error(
        `Invalid item quantity (${String(rawQty)}) for "${id || 'unknown'}" in stock deduction plan.`
      );
    }
    aggregated.set(id, (aggregated.get(id) ?? 0) + rawQty);
  }

  const plans: StockDeductionPlan[] = [];
  for (const [itemId, requestedQty] of aggregated.entries()) {
    const menuDoc = getFromMapOrRecord(catalog.menuById, itemId);
    if (!menuDoc) continue;
    const managed = extractManagedNumericStock(menuDoc);
    if (!managed) continue;
    const remaining = Math.max(0, managed.stock - requestedQty);
    plans.push({
      itemId,
      requestedQty,
      initialStock: managed.stock,
      remainingStock: remaining,
      updatesStockQuantity: managed.updatesQuantity,
      updatesStockCount: managed.updatesCount,
    });
  }
  return plans;
}

export const CANONICAL_STOCK_STATUS_IN_STOCK = 'in_stock' as const;
export const CANONICAL_STOCK_STATUS_OUT_OF_STOCK = 'out_of_stock' as const;

export class MenuStockSyncError extends Error {
  readonly code = 'INVALID_STOCK' as const;

  constructor(message: string) {
    super(message);
    this.name = 'MenuStockSyncError';
  }
}

export interface BuildAdminStockSyncPatchParams {
  existingItem: Partial<MenuItem> | Record<string, unknown>;
  /**
   * Authoritative stock target:
   * - `number`: whole integer 0..100000
   * - `undefined`: unmanaged inventory (no numeric stock fields invented)
   * - `null` or any invalid value: fails closed with MenuStockSyncError
   */
  nextStockQuantity?: unknown;
  /**
   * Explicit Admin availability authorization (`inStock` toggle/checkbox).
   * Increasing stock to > 0 never automatically marks a manually disabled item available.
   */
  authorizedInStock: boolean;
  /**
   * Optional sentinel (e.g. Firestore `deleteField()`) applied when clearing
   * numeric stock back to unmanaged (`nextStockQuantity === undefined`).
   */
  deleteSentinel?: unknown;
  /**
   * Optional timestamp sentinel/value to include as `updatedAt`.
   */
  updatedAt?: unknown;
}

export interface AdminStockSyncPatchResult {
  patch: Record<string, unknown>;
  effectiveInStock: boolean;
  managedStock: number | null;
  clearedFields: ('stockQuantity' | 'stockCount')[];
}

export function buildAdminStockSyncPatch(
  params: BuildAdminStockSyncPatchParams
): AdminStockSyncPatchResult {
  const { existingItem, nextStockQuantity, authorizedInStock, deleteSentinel, updatedAt } =
    params;
  const existingRecord = existingItem as Record<string, unknown>;

  if (typeof authorizedInStock !== 'boolean') {
    throw new MenuStockSyncError('Availability flag inStock must be a boolean.');
  }

  const patch: Record<string, unknown> = {};
  const clearedFields: ('stockQuantity' | 'stockCount')[] = [];
  let effectiveInStock = authorizedInStock;
  let managedStock: number | null = null;

  if (nextStockQuantity === undefined) {
    if ('stockQuantity' in existingRecord && existingRecord.stockQuantity !== undefined) {
      clearedFields.push('stockQuantity');
      if (deleteSentinel !== undefined) {
        patch.stockQuantity = deleteSentinel;
      }
    }
    if ('stockCount' in existingRecord && existingRecord.stockCount !== undefined) {
      clearedFields.push('stockCount');
      if (deleteSentinel !== undefined) {
        patch.stockCount = deleteSentinel;
      }
    }
  } else {
    const parsed = parseStrictStockInt(nextStockQuantity, 'stockQuantity');
    if (parsed.state !== 'valid') {
      throw new MenuStockSyncError(
        parsed.state === 'invalid'
          ? parsed.reason
          : 'Field "stockQuantity" must be a whole integer.'
      );
    }
    managedStock = parsed.value;
    if (managedStock === 0 && authorizedInStock === true) {
      throw new MenuStockSyncError(
        'Items with stockQuantity = 0 cannot be marked available (inStock = true).'
      );
    }
    effectiveInStock = managedStock === 0 ? false : authorizedInStock;
    patch.stockQuantity = managedStock;
    if ('stockCount' in existingRecord && existingRecord.stockCount !== undefined) {
      patch.stockCount = managedStock;
    }
  }

  patch.inStock = effectiveInStock;
  if ('outOfStock' in existingRecord && existingRecord.outOfStock !== undefined) {
    patch.outOfStock = !effectiveInStock;
  }
  if ('isAvailable' in existingRecord && existingRecord.isAvailable !== undefined) {
    patch.isAvailable = effectiveInStock;
  }
  if ('available' in existingRecord && existingRecord.available !== undefined) {
    patch.available = effectiveInStock;
  }
  if ('stockStatus' in existingRecord && existingRecord.stockStatus !== undefined) {
    patch.stockStatus = effectiveInStock
      ? CANONICAL_STOCK_STATUS_IN_STOCK
      : CANONICAL_STOCK_STATUS_OUT_OF_STOCK;
  }
  if (updatedAt !== undefined) {
    patch.updatedAt = updatedAt;
  }

  return {
    patch,
    effectiveInStock,
    managedStock,
    clearedFields,
  };
}

export function buildOrderDeductionMenuPatch(params: {
  plan: StockDeductionPlan;
  existingMenuDoc?: Partial<MenuItem> | Record<string, unknown>;
  updatedAt: unknown;
}): Record<string, unknown> {
  const { plan, existingMenuDoc, updatedAt } = params;
  const menuPatch: Record<string, unknown> = {
    updatedAt,
  };
  if (plan.updatesStockQuantity) {
    menuPatch.stockQuantity = plan.remainingStock;
  }
  if (plan.updatesStockCount) {
    menuPatch.stockCount = plan.remainingStock;
  }
  if (plan.remainingStock === 0) {
    menuPatch.inStock = false;
    if (existingMenuDoc && existingMenuDoc.outOfStock !== undefined) {
      menuPatch.outOfStock = true;
    }
    if (existingMenuDoc && existingMenuDoc.isAvailable !== undefined) {
      menuPatch.isAvailable = false;
    }
    if (existingMenuDoc && existingMenuDoc.available !== undefined) {
      menuPatch.available = false;
    }
    if (existingMenuDoc && existingMenuDoc.stockStatus !== undefined) {
      menuPatch.stockStatus = CANONICAL_STOCK_STATUS_OUT_OF_STOCK;
    }
  }
  return menuPatch;
}

export interface StockRestorationItemPlan {
  itemId: string;
  requestedQuantity: number;
  restored: boolean;
  resolutionState: StockRestorationResolutionState;
  previousStock?: number;
  restoredStock?: number;
  updatesStockQuantity: boolean;
  updatesStockCount: boolean;
}

export interface StockRestorationPlanResult {
  items: StockRestorationItemPlan[];
  allResolved: boolean;
  unresolvedItemIds: string[];
  reconciliationStatus: InventoryReconciliationStatus;
}

export function computeStockRestorationPlan(
  orderItems: OrderLineItem[],
  menuById: Map<string, MenuItem> | Record<string, MenuItem>
): StockRestorationPlanResult {
  if (
    !Array.isArray(orderItems) ||
    orderItems.length === 0 ||
    orderItems.length > VALIDATION_LIMITS.order.maxItems
  ) {
    throw new Error(
      `Invalid order item count (${Array.isArray(orderItems) ? orderItems.length : 0}) for stock restoration plan; expected 1–${VALIDATION_LIMITS.order.maxItems}.`
    );
  }

  const aggregated = new Map<string, number>();
  for (const item of orderItems) {
    const id = typeof item.itemId === 'string' ? item.itemId.trim() : '';
    const rawQty = (item as { quantity?: unknown }).quantity;
    if (
      !id ||
      typeof rawQty !== 'number' ||
      !Number.isSafeInteger(rawQty) ||
      rawQty < 1 ||
      rawQty > VALIDATION_LIMITS.order.maxQuantityPerItem
    ) {
      throw new Error(
        `Invalid order line item quantity (${String(rawQty)}) for "${id || 'unknown'}" during stock restoration.`
      );
    }
    aggregated.set(id, (aggregated.get(id) ?? 0) + rawQty);
  }

  const items: StockRestorationItemPlan[] = [];
  const unresolvedItemIds: string[] = [];

  for (const [itemId, requestedQuantity] of aggregated.entries()) {
    const menuDoc = getFromMapOrRecord(menuById, itemId);
    if (!menuDoc) {
      unresolvedItemIds.push(itemId);
      items.push({
        itemId,
        requestedQuantity,
        restored: false,
        resolutionState: 'missing_menu_doc',
        updatesStockQuantity: false,
        updatesStockCount: false,
      });
      continue;
    }

    const stockCheck = validateMenuStock(menuDoc);
    if (stockCheck.blockingCode === 'INVALID_STOCK') {
      unresolvedItemIds.push(itemId);
      items.push({
        itemId,
        requestedQuantity,
        restored: false,
        resolutionState: 'invalid_stock_state',
        updatesStockQuantity: false,
        updatesStockCount: false,
      });
      continue;
    }

    if (stockCheck.managedStock === null) {
      items.push({
        itemId,
        requestedQuantity,
        restored: true,
        resolutionState: 'unmanaged_catalog_item',
        updatesStockQuantity: false,
        updatesStockCount: false,
      });
      continue;
    }

    const restoredStock = stockCheck.managedStock + requestedQuantity;
    if (restoredStock > VALIDATION_LIMITS.menuItem.stockQuantityMax) {
      unresolvedItemIds.push(itemId);
      items.push({
        itemId,
        requestedQuantity,
        restored: false,
        resolutionState: 'invalid_stock_state',
        previousStock: stockCheck.managedStock,
        updatesStockQuantity: false,
        updatesStockCount: false,
      });
      continue;
    }

    items.push({
      itemId,
      requestedQuantity,
      restored: true,
      resolutionState: 'restored',
      previousStock: stockCheck.managedStock,
      restoredStock,
      updatesStockQuantity: stockCheck.updatesStockQuantity,
      updatesStockCount: stockCheck.updatesStockCount,
    });
  }

  const allResolved = unresolvedItemIds.length === 0;
  return {
    items,
    allResolved,
    unresolvedItemIds,
    reconciliationStatus: allResolved
      ? 'reconciliation_completed'
      : 'inventory_reconciliation_pending',
  };
}

export function buildOrderRestorationMenuPatch(params: {
  plan: StockRestorationItemPlan;
  updatedAt: unknown;
}): Record<string, unknown> | null {
  const { plan, updatedAt } = params;
  if (!plan.restored || plan.resolutionState !== 'restored' || plan.restoredStock === undefined) {
    return null;
  }
  if (!plan.updatesStockQuantity && !plan.updatesStockCount) {
    return null;
  }
  const menuPatch: Record<string, unknown> = {
    updatedAt,
  };
  if (plan.updatesStockQuantity) {
    menuPatch.stockQuantity = plan.restoredStock;
  }
  if (plan.updatesStockCount) {
    menuPatch.stockCount = plan.restoredStock;
  }
  return menuPatch;
}

const ALLOWED_MENU_DOCUMENT_KEYS = new Set<string>([
  'id',
  'name',
  'nameAr',
  'category',
  'price',
  'description',
  'descriptionAr',
  'inStock',
  'isAvailable',
  'available',
  'outOfStock',
  'stockStatus',
  'stockQuantity',
  'stockCount',
  'imageUrl',
  'storagePath',
  'allowMilkOption',
  'coconutMilkPrice',
  'allowTemperature',
  'createdAt',
  'updatedAt',
]);

export type MenuRulesGuardResult =
  | {
      ok: true;
      stockValidation: MenuStockValidationResult;
    }
  | {
      ok: false;
      code: 'INVALID_STOCK' | 'OUT_OF_STOCK' | 'INVALID_MENU_DOC';
      messageEn: string;
      messageAr: string;
    };

export function validateMenuItemRulesCompatibility(
  item: MenuItem,
  options: { nextCategory?: string; requireStockConsistency?: boolean } = {}
): MenuRulesGuardResult {
  const stockValidation = validateMenuStock(item);
  if (stockValidation.blockingCode === 'INVALID_STOCK') {
    return {
      ok: false,
      code: 'INVALID_STOCK',
      messageEn:
        stockValidation.blockingMessageEn ||
        `Product "${item.name || item.id}" has invalid stock data that must be repaired before updating.`,
      messageAr:
        stockValidation.blockingMessageAr ||
        `بيانات المخزون للصنف "${item.nameAr || item.name || item.id}" غير صالحة ويجب تصحيحها أولاً.`,
    };
  }

  const record = item as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_MENU_DOCUMENT_KEYS.has(key)) {
      return {
        ok: false,
        code: 'INVALID_MENU_DOC',
        messageEn: `Product "${item.name || item.id}" contains legacy field "${key}" that requires cleanup before update.`,
        messageAr: `الصنف "${item.nameAr || item.name || item.id}" يحتوي على الحقل القديم "${key}" ويلزم تنظيفه قبل التحديث.`,
      };
    }
  }

  if (
    typeof item.name !== 'string' ||
    item.name.trim().length < 1 ||
    item.name.length > VALIDATION_LIMITS.menuItem.nameMaxLength
  ) {
    return {
      ok: false,
      code: 'INVALID_MENU_DOC',
      messageEn: `Product "${item.id}" has an invalid name and must be repaired in Menu Manager.`,
      messageAr: `اسم الصنف "${item.id}" غير صالح ويلزم تصحيحه في إدارة القائمة.`,
    };
  }

  const targetCategory = options.nextCategory !== undefined ? options.nextCategory : item.category;
  if (
    typeof targetCategory !== 'string' ||
    targetCategory.trim().length < 1 ||
    targetCategory.trim().length > VALIDATION_LIMITS.menuItem.categoryMaxLength
  ) {
    return {
      ok: false,
      code: 'INVALID_MENU_DOC',
      messageEn: `Category name must be 1–${VALIDATION_LIMITS.menuItem.categoryMaxLength} characters.`,
      messageAr: `يجب أن يكون اسم الفئة بين 1 و ${VALIDATION_LIMITS.menuItem.categoryMaxLength} حرفاً.`,
    };
  }

  if (
    typeof item.price !== 'number' ||
    !Number.isFinite(item.price) ||
    item.price < 0 ||
    item.price > VALIDATION_LIMITS.menuItem.priceMax
  ) {
    return {
      ok: false,
      code: 'INVALID_MENU_DOC',
      messageEn: `Product "${item.name || item.id}" has an invalid price and must be repaired first.`,
      messageAr: `سعر الصنف "${item.nameAr || item.name || item.id}" غير صالح ويلزم تصحيحه أولاً.`,
    };
  }

  if (
    typeof item.description !== 'string' ||
    item.description.length > VALIDATION_LIMITS.menuItem.descriptionMaxLength
  ) {
    return {
      ok: false,
      code: 'INVALID_MENU_DOC',
      messageEn: `Product "${item.name || item.id}" has an invalid description and must be repaired first.`,
      messageAr: `وصف الصنف "${item.nameAr || item.name || item.id}" غير صالح ويلزم تصحيحه أولاً.`,
    };
  }

  if (
    typeof item.imageUrl !== 'string' ||
    item.imageUrl.length > VALIDATION_LIMITS.menuItem.imageUrlMaxLength ||
    item.imageUrl.trim().toLowerCase().startsWith('data:')
  ) {
    return {
      ok: false,
      code: 'INVALID_MENU_DOC',
      messageEn: `Product "${item.name || item.id}" uses a blocked or oversized imageUrl (data: URIs are rejected by rules) and must be repaired first.`,
      messageAr: `رابط صورة الصنف "${item.nameAr || item.name || item.id}" غير صالح (روابط data: مرفوضة) ويلزم تصحيحه أولاً.`,
    };
  }

  if (
    typeof item.storagePath !== 'string' ||
    item.storagePath.length > VALIDATION_LIMITS.menuItem.storagePathMaxLength
  ) {
    return {
      ok: false,
      code: 'INVALID_MENU_DOC',
      messageEn: `Product "${item.name || item.id}" is missing a valid storagePath field and must be repaired first.`,
      messageAr: `حقل مسار التخزين (storagePath) للصنف "${item.nameAr || item.name || item.id}" غير صالح ويلزم تصحيحه أولاً.`,
    };
  }

  if (options.requireStockConsistency !== false) {
    if (stockValidation.managedStock === 0 && item.inStock === true) {
      return {
        ok: false,
        code: 'INVALID_STOCK',
        messageEn: `Product "${item.name || item.id}" has stockQuantity = 0 while marked In Stock. Repair stock flags before updating.`,
        messageAr: `الصنف "${item.nameAr || item.name || item.id}" كميته 0 ولكنه محدد كمتوفر. يرجى تصحيح حالة المخزون أولاً.`,
      };
    }
    if (
      (item.isAvailable !== undefined && item.isAvailable !== item.inStock) ||
      (item.available !== undefined && item.available !== item.inStock) ||
      (item.outOfStock !== undefined && item.outOfStock === item.inStock)
    ) {
      return {
        ok: false,
        code: 'INVALID_STOCK',
        messageEn: `Product "${item.name || item.id}" has conflicting availability flags (inStock / outOfStock / isAvailable). Repair in Menu Manager before updating.`,
        messageAr: `الصنف "${item.nameAr || item.name || item.id}" يحتوي على علامات توفر متعارضة. يرجى تصحيحه في إدارة القائمة أولاً.`,
      };
    }
    if (typeof item.stockStatus === 'string') {
      const normalizedStatus = item.stockStatus.trim().toLowerCase();
      if (
        (ALLOWED_POSITIVE_STOCK_STATUSES.has(normalizedStatus) && item.inStock !== true) ||
        (DISALLOWED_STOCK_STATUSES.has(normalizedStatus) && item.inStock !== false)
      ) {
        return {
          ok: false,
          code: 'INVALID_STOCK',
          messageEn: `Product "${item.name || item.id}" has stockStatus "${item.stockStatus}" contradicting inStock=${String(item.inStock)}. Repair in Menu Manager first.`,
          messageAr: `حالة المخزون "${item.stockStatus}" للصنف "${item.nameAr || item.name || item.id}" تتعارض مع حالة التوفر. يرجى تصحيحها أولاً.`,
        };
      }
    }
  }

  return { ok: true, stockValidation };
}

export type MenuStockToggleResult =
  | {
      ok: true;
      nextInStock: boolean;
      stockSync: AdminStockSyncPatchResult;
    }
  | {
      ok: false;
      code: 'INVALID_STOCK' | 'OUT_OF_STOCK' | 'INVALID_MENU_DOC';
      messageEn: string;
      messageAr: string;
    };

export function prepareMenuStockToggleUpdate(
  item: MenuItem,
  updatedAt: unknown
): MenuStockToggleResult {
  const compat = validateMenuItemRulesCompatibility(item, {
    requireStockConsistency: false,
  });
  if (!compat.ok) {
    return {
      ok: false,
      code: compat.code,
      messageEn: compat.messageEn,
      messageAr: compat.messageAr,
    };
  }

  const nextInStock = !item.inStock;
  if (nextInStock && compat.stockValidation.managedStock === 0) {
    return {
      ok: false,
      code: 'OUT_OF_STOCK',
      messageEn:
        'This item has stock quantity = 0. Increase or clear stock quantity before marking it In Stock.',
      messageAr:
        'كمية المخزون لهذا الصنف هي 0. يرجى رفع كمية المخزون أو مسحها قبل تفعيل التوفر.',
    };
  }

  const stockSync = buildAdminStockSyncPatch({
    existingItem: item as unknown as Record<string, unknown>,
    nextStockQuantity: compat.stockValidation.managedStock ?? undefined,
    authorizedInStock: nextInStock,
    updatedAt,
  });

  return {
    ok: true,
    nextInStock,
    stockSync,
  };
}

export type CategoryMenuMigrationPlan =
  | {
      ok: true;
      updates: Array<{
        itemId: string;
        patch: { category: string; updatedAt: unknown };
      }>;
    }
  | {
      ok: false;
      blockedItemIds: string[];
      messageEn: string;
      messageAr: string;
    };

export function prepareCategoryMenuUpdates(
  affectedItems: MenuItem[],
  nextCategory: string,
  updatedAt: unknown
): CategoryMenuMigrationPlan {
  const trimmedNextCategory = nextCategory.trim();
  if (
    !trimmedNextCategory ||
    trimmedNextCategory.length > VALIDATION_LIMITS.menuItem.categoryMaxLength
  ) {
    return {
      ok: false,
      blockedItemIds: [],
      messageEn: `Category name must be 1–${VALIDATION_LIMITS.menuItem.categoryMaxLength} characters.`,
      messageAr: `يجب أن يكون اسم الفئة بين 1 و ${VALIDATION_LIMITS.menuItem.categoryMaxLength} حرفاً.`,
    };
  }

  const blockedItemIds: string[] = [];
  let firstErrorEn = '';
  let firstErrorAr = '';

  for (const item of affectedItems) {
    const compat = validateMenuItemRulesCompatibility(item, {
      nextCategory: trimmedNextCategory,
      requireStockConsistency: true,
    });
    if (!compat.ok) {
      blockedItemIds.push(item.id);
      if (!firstErrorEn) {
        firstErrorEn = compat.messageEn;
        firstErrorAr = compat.messageAr;
      }
    }
  }

  if (blockedItemIds.length > 0) {
    return {
      ok: false,
      blockedItemIds,
      messageEn: firstErrorEn,
      messageAr: firstErrorAr,
    };
  }

  return {
    ok: true,
    updates: affectedItems.map((item) => ({
      itemId: item.id,
      patch: {
        category: trimmedNextCategory,
        updatedAt,
      },
    })),
  };
}


