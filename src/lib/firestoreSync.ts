import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  where,
  writeBatch,
  type DocumentData,
} from 'firebase/firestore';
import { canonicalizeProductId, MENU_ITEMS, CATEGORIES } from '../data/menu';
import type {
  Billboard,
  CoffeeOptionsSettings,
  Language,
  MediaType,
  MenuItem,
  Order,
  OrderLineItem,
  OrderReconciliationStatus,
  OrderRequest,
  OrderRequestCustomizationSelection,
  OrderRequestItem,
  OrderRequestReviewStatus,
  OrderRequestStatus,
  OrderStatus,
  OrderType,
  SelectedCustomizationItem,
  StoreSettings,
} from '../types';
import { DEFAULT_COFFEE_OPTIONS, MAX_ITEM_QUANTITY_CAP } from './customization';
import {
  auth,
  db,
  ensureGuestFirebaseSession,
  handleFirestoreError,
  OperationType,
  resolveStorageUrl,
} from './firebase';
import { roundCurrency } from './format';
import { normalizeOrderStatus } from './orderStatus';

function inferMediaType(data: DocumentData, url: string): MediaType {
  const explicit = String(data.mediaType ?? data.type ?? '').toLowerCase();
  if (explicit === 'video' || explicit.startsWith('video/')) return 'video';
  if (explicit === 'image' || explicit.startsWith('image/')) return 'image';
  if (data.videoUrl && !data.imageUrl) return 'video';
  if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(url)) return 'video';
  return 'image';
}

function isBillboardActive(data: DocumentData): boolean {
  if (typeof data.isActive === 'boolean') return data.isActive;
  if (typeof data.active === 'boolean') return data.active;
  return true;
}

export const MAX_STOCK_QUANTITY = 100000;

const IN_STOCK_STATUS_VALUES = new Set([
  'in_stock',
  'in-stock',
  'instock',
  'available',
]);

export interface MenuDocStockEvaluation {
  hasManagedStock: boolean;
  hasInvalidStock: boolean;
  canonicalStockQuantity?: number;
  stockQuantity?: number;
  stockCount?: number;
  isAvailable: boolean;
}

function isValidNonNegativeStockInt(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_STOCK_QUANTITY
  );
}

export function evaluateMenuDocStock(data: DocumentData): MenuDocStockEvaluation {
  const hasInStockBool = typeof data.inStock === 'boolean';
  const hasInvalidOutOfStock =
    data.outOfStock !== undefined &&
    data.outOfStock !== null &&
    typeof data.outOfStock !== 'boolean';
  const hasInvalidIsAvailable =
    data.isAvailable !== undefined &&
    data.isAvailable !== null &&
    typeof data.isAvailable !== 'boolean';
  const hasInvalidAvailable =
    data.available !== undefined &&
    data.available !== null &&
    typeof data.available !== 'boolean';

  let hasInvalidStockStatus = false;
  let stockStatusAvailable = true;
  if (data.stockStatus !== undefined && data.stockStatus !== null) {
    if (typeof data.stockStatus !== 'string') {
      hasInvalidStockStatus = true;
      stockStatusAvailable = false;
    } else {
      const normalizedStatus = data.stockStatus.trim().toLowerCase();
      if (!IN_STOCK_STATUS_VALUES.has(normalizedStatus)) {
        hasInvalidStockStatus = true;
        stockStatusAvailable = false;
      }
    }
  }

  const hasInvalidBooleanFlags =
    !hasInStockBool ||
    hasInvalidOutOfStock ||
    hasInvalidIsAvailable ||
    hasInvalidAvailable;

  const booleanAvailable =
    hasInStockBool &&
    data.inStock === true &&
    !hasInvalidOutOfStock &&
    data.outOfStock !== true &&
    !hasInvalidIsAvailable &&
    data.isAvailable !== false &&
    !hasInvalidAvailable &&
    data.available !== false &&
    stockStatusAvailable;

  const hasStockQuantityField = data.stockQuantity !== undefined;
  const hasStockCountField = data.stockCount !== undefined;

  if (!hasStockQuantityField && !hasStockCountField) {
    return {
      hasManagedStock: false,
      hasInvalidStock: hasInvalidBooleanFlags || hasInvalidStockStatus,
      isAvailable: booleanAvailable,
    };
  }

  let validStockQuantity: number | undefined;
  let validStockCount: number | undefined;

  if (hasStockQuantityField) {
    if (!isValidNonNegativeStockInt(data.stockQuantity)) {
      return {
        hasManagedStock: true,
        hasInvalidStock: true,
        isAvailable: false,
      };
    }
    validStockQuantity = data.stockQuantity;
  }

  if (hasStockCountField) {
    if (!isValidNonNegativeStockInt(data.stockCount)) {
      return {
        hasManagedStock: true,
        hasInvalidStock: true,
        isAvailable: false,
      };
    }
    validStockCount = data.stockCount;
  }

  if (
    validStockQuantity !== undefined &&
    validStockCount !== undefined &&
    validStockQuantity !== validStockCount
  ) {
    return {
      hasManagedStock: true,
      hasInvalidStock: true,
      isAvailable: false,
    };
  }

  const canonicalStockQuantity = validStockQuantity ?? validStockCount;
  return {
    hasManagedStock: true,
    hasInvalidStock: hasInvalidBooleanFlags || hasInvalidStockStatus,
    canonicalStockQuantity,
    stockQuantity: validStockQuantity,
    stockCount: validStockCount,
    isAvailable:
      booleanAvailable &&
      canonicalStockQuantity !== undefined &&
      canonicalStockQuantity > 0,
  };
}

export function isMenuItemInStock(data: DocumentData): boolean {
  return evaluateMenuDocStock(data).isAvailable;
}

function extractTimestampMs(val: unknown): number | undefined {
  if (!val) return undefined;
  if (val instanceof Timestamp) return val.toMillis();
  if (
    typeof val === 'object' &&
    val !== null &&
    'toMillis' in val &&
    typeof (val as { toMillis: () => number }).toMillis === 'function'
  ) {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    return Number.isNaN(parsed) ? undefined : parsed;
  }
  return undefined;
}

function pickRawImageField(data: DocumentData): string {
  const candidates = [
    data.imageUrl,
    data.storagePath,
    data.mediaUrl,
    data.photoUrl,
    data.image,
    data.url,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function pickRawBillboardMediaField(data: DocumentData): string {
  const candidates = [
    data.mediaUrl,
    data.storagePath,
    data.videoUrl,
    data.imageUrl,
    data.image,
    data.url,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return '';
}

function findLocalCatalogMatch(id: string, name: string) {
  const canonical = canonicalizeProductId(id).toLowerCase();
  const cleanId = id.trim().toLowerCase();
  const cleanName = name.trim().toLowerCase();
  return MENU_ITEMS.find(
    (item) =>
      item.id.toLowerCase() === canonical ||
      item.id.toLowerCase() === cleanId ||
      item.nameEn.toLowerCase() === cleanName ||
      item.nameAr.toLowerCase() === cleanName,
  );
}

function findCategoryArabicLabel(category: string): string | undefined {
  const clean = category.trim().toLowerCase();
  const found = CATEGORIES.find((c) => c.en.toLowerCase() === clean || c.id.toLowerCase() === clean);
  return found?.ar;
}

function parseOptionalString(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseStringList(val: unknown): string[] | undefined {
  if (Array.isArray(val)) {
    const cleaned = val
      .map((entry) => (typeof entry === 'string' ? entry.trim() : ''))
      .filter((entry) => entry.length > 0);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  if (typeof val === 'string') {
    const cleaned = val
      .split(/[,،·/|]+/)
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
    return cleaned.length > 0 ? cleaned : undefined;
  }
  return undefined;
}

export function subscribeBillboards(
  onData: (billboards: Billboard[]) => void,
  onError: (err: Error) => void,
): () => void {
  // Admin App's Firestore rules require filtering by isActive == true for public list queries
  const billboardsQuery = query(collection(db, 'billboards'), where('isActive', '==', true));

  return onSnapshot(
    billboardsQuery,
    async (snapshot) => {
      try {
        const activeDocs = snapshot.docs
          .map((d) => ({ id: d.id, data: d.data() }))
          .filter(({ data }) => isBillboardActive(data));

        const resolved = await Promise.all(
          activeDocs.map(async ({ id, data }) => {
            const rawMedia = pickRawBillboardMediaField(data);
            const mediaUrl = await resolveStorageUrl(rawMedia);
            const mediaType = inferMediaType(data, mediaUrl || rawMedia);

            return {
              id,
              title: String(data.title ?? 'Palm Metric'),
              titleAr: data.titleAr ? String(data.titleAr) : undefined,
              titleEn: data.titleEn ? String(data.titleEn) : undefined,
              subtitle: data.subtitle ? String(data.subtitle) : undefined,
              subtitleAr: data.subtitleAr ? String(data.subtitleAr) : undefined,
              subtitleEn: data.subtitleEn ? String(data.subtitleEn) : undefined,
              mediaUrl,
              mediaType,
              active: true,
              order: typeof data.order === 'number' ? data.order : 50,
              category: data.category ? String(data.category) : undefined,
              ctaLabel: data.ctaLabel ? String(data.ctaLabel) : undefined,
              badge: data.badge ? String(data.badge) : undefined,
              isOffer: Boolean(data.badge),
              sourceCollection: 'billboards',
            } satisfies Billboard;
          }),
        );

        resolved.sort((a, b) => a.order - b.order);
        onData(resolved.filter((b) => Boolean(b.mediaUrl || b.title)));
      } catch (err) {
        onError(err instanceof Error ? err : new Error(String(err)));
      }
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'billboards');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export const FALLBACK_MENU_ITEMS: MenuItem[] = MENU_ITEMS.map((item, idx) => {
  const cat = CATEGORIES.find((c) => c.id === item.categoryId);
  return {
    id: item.id,
    name: item.nameEn,
    nameAr: item.nameAr,
    nameEn: item.nameEn,
    description: '',
    price: item.price,
    category: cat?.en || 'Specialty',
    categoryAr: cat?.ar,
    imageUrl: '',
    inStock: true,
    supportsTemp: item.supportsTemp,
    order: idx,
    origin: item.origin,
    originAr: item.originAr,
    country: item.country,
    countryAr: item.countryAr,
  };
});

export function mapMenuDocToMenuItem(
  id: string,
  data: DocumentData,
  imageUrl: string,
): MenuItem {
  const name = String(data.name ?? 'Untitled Item');
  const localMatch = findLocalCatalogMatch(id, name);
  const localIdx = localMatch ? MENU_ITEMS.indexOf(localMatch) : -1;
  const localCat = localMatch
    ? CATEGORIES.find((c) => c.id === localMatch.categoryId)
    : undefined;

  const rawCategory = parseOptionalString(data.category);
  const matchedCatByIdOrName = rawCategory
    ? CATEGORIES.find(
        (c) =>
          c.id.toLowerCase() === rawCategory.toLowerCase() ||
          c.en.toLowerCase() === rawCategory.toLowerCase() ||
          c.ar === rawCategory,
      )
    : undefined;
  const categoryText =
    matchedCatByIdOrName?.en ?? rawCategory ?? localCat?.en ?? 'Specialty';

  const nameAr = parseOptionalString(data.nameAr) ?? localMatch?.nameAr;
  const nameEn = parseOptionalString(data.nameEn) ?? name;
  const categoryArText =
    parseOptionalString(data.categoryAr) ??
    findCategoryArabicLabel(categoryText) ??
    localCat?.ar;

  const isCoffeeOfTheDay =
    id.toLowerCase().startsWith('cotd') ||
    /coffee\s*of\s*the\s*day|قهوة\s*اليوم/i.test(`${name} ${nameAr ?? ''}`);

  const price = Number(data.price ?? 0);
  const stockEval = evaluateMenuDocStock(data);

  return {
    id,
    name,
    nameAr,
    nameEn,
    description: String(data.description ?? ''),
    descriptionAr: parseOptionalString(data.descriptionAr),
    price: Number.isFinite(price) ? price : 0,
    originalPrice:
      typeof data.originalPrice === 'number' && Number.isFinite(data.originalPrice)
        ? data.originalPrice
        : undefined,
    isOffer: typeof data.isOffer === 'boolean' ? data.isOffer : undefined,
    offerLabel: parseOptionalString(data.offerLabel),
    category: categoryText,
    categoryAr: categoryArText,
    imageUrl,
    inStock: stockEval.isAvailable,
    isAvailable: typeof data.isAvailable === 'boolean' ? data.isAvailable : undefined,
    available: typeof data.available === 'boolean' ? data.available : undefined,
    outOfStock: typeof data.outOfStock === 'boolean' ? data.outOfStock : undefined,
    stockQuantity: stockEval.canonicalStockQuantity,
    stockCount: stockEval.stockCount,
    prepTime: parseOptionalString(data.prepTime),
    supportsTemp:
      isCoffeeOfTheDay ||
      Boolean(localMatch?.supportsTemp) ||
      Boolean(data.allowTemperature) ||
      Boolean(data.supportsTemp) ||
      /hot\s*\/\s*cold|حار\s*\/\s*بارد/i.test(`${name} ${nameAr ?? ''}`),
    allowMilkOption:
      typeof data.allowMilkOption === 'boolean' ? data.allowMilkOption : undefined,
    coconutMilkPrice:
      typeof data.coconutMilkPrice === 'number' &&
      Number.isFinite(data.coconutMilkPrice)
        ? data.coconutMilkPrice
        : undefined,
    allowTemperature:
      typeof data.allowTemperature === 'boolean' ? data.allowTemperature : undefined,
    order:
      typeof data.order === 'number'
        ? data.order
        : localIdx >= 0
          ? localIdx
          : undefined,
    origin: parseOptionalString(data.origin) ?? localMatch?.origin,
    originAr: parseOptionalString(data.originAr) ?? localMatch?.originAr,
    region: parseOptionalString(data.region),
    regionAr: parseOptionalString(data.regionAr),
    country: parseOptionalString(data.country) ?? localMatch?.country,
    countryAr: parseOptionalString(data.countryAr) ?? localMatch?.countryAr,
    processingMethod: parseOptionalString(data.processingMethod),
    processingMethodAr: parseOptionalString(data.processingMethodAr),
    roastLevel: parseOptionalString(data.roastLevel),
    altitude: parseOptionalString(data.altitude),
    variety: parseOptionalString(data.variety),
    tastingNotes: parseStringList(data.tastingNotes),
    tastingNotesAr: parseStringList(data.tastingNotesAr),
    brewMethods: parseStringList(data.brewMethods),
    producer: parseOptionalString(data.producer),
  };
}

export async function mapMenuSnapshotDocsToItems(
  docs: Array<{ id: string; data: DocumentData }>,
  resolveImage: (rawPath: string) => Promise<string> = resolveStorageUrl,
): Promise<MenuItem[]> {
  if (docs.length === 0) {
    return FALLBACK_MENU_ITEMS;
  }

  const resolved = await Promise.all(
    docs.map(async ({ id, data }) => {
      const rawImage = pickRawImageField(data);
      const imageUrl = await resolveImage(rawImage);
      return mapMenuDocToMenuItem(id, data, imageUrl);
    }),
  );

  resolved.sort((a, b) => {
    if (a.order !== undefined && b.order !== undefined) return a.order - b.order;
    if (a.order !== undefined) return -1;
    if (b.order !== undefined) return 1;
    if (a.category !== b.category) return a.category.localeCompare(b.category);
    return a.name.localeCompare(b.name);
  });

  return resolved.length > 0 ? resolved : FALLBACK_MENU_ITEMS;
}

export function createMenuSnapshotHandlers(
  onData: (items: MenuItem[]) => void,
  resolveImage: (rawPath: string) => Promise<string> = resolveStorageUrl,
) {
  return {
    async onSnapshotData(
      docs: Array<{ id: string; data: DocumentData }>,
      isEmpty: boolean,
    ): Promise<void> {
      try {
        if (isEmpty || docs.length === 0) {
          onData(FALLBACK_MENU_ITEMS);
          return;
        }
        const items = await mapMenuSnapshotDocsToItems(docs, resolveImage);
        onData(items);
      } catch (err) {
        console.warn('Error processing menu snapshot, falling back to local catalog:', err);
        onData(FALLBACK_MENU_ITEMS);
      }
    },
    onSnapshotError(error: unknown): void {
      console.warn('Menu Firestore query offline/unavailable, falling back to local catalog:', error);
      onData(FALLBACK_MENU_ITEMS);
    },
  };
}

export function subscribeMenu(
  onData: (items: MenuItem[]) => void,
  _onError: (err: Error) => void,
): () => void {
  // Admin App's Firestore rules require filtering by inStock == true for public list queries
  const menuQuery = query(collection(db, 'menu'), where('inStock', '==', true));
  const handlers = createMenuSnapshotHandlers(onData);

  return onSnapshot(
    menuQuery,
    async (snapshot) => {
      await handlers.onSnapshotData(
        snapshot.docs.map((d) => ({ id: d.id, data: d.data() })),
        snapshot.empty,
      );
    },
    (error) => {
      handlers.onSnapshotError(error);
    },
  );
}

export function subscribeStoreSettings(
  onData: (settings: StoreSettings) => void,
): () => void {
  let latestSettings: StoreSettings = {
    storeOpen: true,
    coffeeOptions: { ...DEFAULT_COFFEE_OPTIONS },
  };
  onData(latestSettings);

  // Admin App stores milk & temperature configuration at settings/coffeeOptions (public get)
  const coffeeOptionsRef = doc(db, 'settings', 'coffeeOptions');
  const unsubCoffee = onSnapshot(
    coffeeOptionsRef,
    (snap) => {
      if (!snap.exists()) {
        latestSettings = {
          ...latestSettings,
          coffeeOptions: { ...DEFAULT_COFFEE_OPTIONS },
        };
        onData(latestSettings);
        return;
      }
      const data = snap.data();
      const parsedCoffee: CoffeeOptionsSettings = {
        milkSelectionEnabled:
          typeof data.milkSelectionEnabled === 'boolean'
            ? data.milkSelectionEnabled
            : DEFAULT_COFFEE_OPTIONS.milkSelectionEnabled,
        coconutMilkExtraPrice:
          typeof data.coconutMilkExtraPrice === 'number' &&
          Number.isFinite(data.coconutMilkExtraPrice) &&
          data.coconutMilkExtraPrice >= 0
            ? roundCurrency(Math.min(500, data.coconutMilkExtraPrice))
            : DEFAULT_COFFEE_OPTIONS.coconutMilkExtraPrice,
        hotColdSelectionEnabled:
          typeof data.hotColdSelectionEnabled === 'boolean'
            ? data.hotColdSelectionEnabled
            : DEFAULT_COFFEE_OPTIONS.hotColdSelectionEnabled,
        updatedAtMs: extractTimestampMs(data.updatedAt),
      };
      latestSettings = {
        ...latestSettings,
        coffeeOptions: parsedCoffee,
      };
      onData(latestSettings);
    },
    (error) => {
      console.warn('settings/coffeeOptions listener unavailable, using defaults:', error);
    },
  );

  return () => {
    unsubCoffee();
  };
}

export class GuestFirebaseAuthUnavailableError extends Error {
  readonly code?: string;
  constructor(code?: string) {
    super(
      code
        ? `Guest Firebase session unavailable (${code}). Enable Anonymous Auth in Firebase Console.`
        : 'Guest Firebase session unavailable.',
    );
    this.name = 'GuestFirebaseAuthUnavailableError';
    this.code = code;
  }
}

export interface CreateOrderInput {
  orderType: OrderType;
  customerName: string;
  customerPhone: string;
  orderNote?: string;
  items: OrderLineItem[];
  total: number;
  lang?: Language;
}

function sanitizeSelectedCustomizations(
  items: SelectedCustomizationItem[] | undefined,
): SelectedCustomizationItem[] | undefined {
  if (!Array.isArray(items) || items.length === 0) return undefined;
  if (items.length > MAX_ORDER_ITEM_CUSTOMIZATIONS) {
    throw new OrderRequestError(
      'invalid-argument',
      `Each item can include at most ${MAX_ORDER_ITEM_CUSTOMIZATIONS} customization selections.`,
      'CUSTOMIZATIONS_COUNT_OUT_OF_RANGE',
    );
  }
  const cleaned = items.map((sel) => ({
    groupId: String(sel.groupId || '').slice(0, 80),
    groupName: String(sel.groupName || '').slice(0, 120),
    ...(sel.groupNameAr ? { groupNameAr: String(sel.groupNameAr).slice(0, 120) } : {}),
    optionId: String(sel.optionId || '').slice(0, 80),
    optionName: String(sel.optionName || '').slice(0, 120),
    ...(sel.optionNameAr ? { optionNameAr: String(sel.optionNameAr).slice(0, 120) } : {}),
    additionalPrice: roundCurrency(
      typeof sel.additionalPrice === 'number' &&
        Number.isFinite(sel.additionalPrice) &&
        sel.additionalPrice > 0
        ? Math.min(5000, sel.additionalPrice)
        : 0,
    ),
  }));
  return cleaned.length > 0 ? cleaned : undefined;
}

export interface CanonicalOrderPayload {
  orderNumber: string;
  customerUid: string;
  customerName: string;
  customerContact: string;
  items: Record<string, unknown>[];
  totalBill: number;
  status: 'Pending';
  notes: string;
}

export function buildCanonicalOrderPayload(
  input: CreateOrderInput,
  customerUid: string,
  orderNumber: string,
): CanonicalOrderPayload {
  const cleanUid = customerUid.trim();
  if (!cleanUid || cleanUid.length > 128) {
    throw new GuestFirebaseAuthUnavailableError('auth/missing-uid');
  }

  const customerName = input.customerName.trim().slice(0, 80);
  const customerContact = input.customerPhone.trim().slice(0, 80);
  const rawUserNote = input.orderNote?.trim() || '';

  if (!customerName) {
    throw new Error('Customer name is required.');
  }
  if (customerContact.length < 4) {
    throw new Error('Mobile number must be at least 4 characters.');
  }
  if (input.items.length === 0 || input.items.length > MAX_ORDER_REQUEST_ITEMS) {
    throw new Error(`Order must include between 1 and ${MAX_ORDER_REQUEST_ITEMS} items.`);
  }

  const sanitizedItems = input.items.map((item) => {
    if (
      typeof item.quantity !== 'number' ||
      !Number.isFinite(item.quantity) ||
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > MAX_ORDER_ITEM_QUANTITY
    ) {
      throw new OrderRequestError(
        'invalid-argument',
        `Item quantity must be a whole number between 1 and ${MAX_ORDER_ITEM_QUANTITY}.`,
        'INVALID_QUANTITY',
      );
    }
    const cleanQty = item.quantity;
    const cleanUnitPrice = roundCurrency(
      typeof item.price === 'number' && Number.isFinite(item.price) && item.price >= 0
        ? Math.min(100000, item.price)
        : 0,
    );
    const selectedCustomizations = sanitizeSelectedCustomizations(item.selectedCustomizations);
    const specialInstructions = item.specialInstructions?.trim().slice(0, 160) || undefined;

    const entry: Record<string, unknown> = {
      itemId: item.itemId.slice(0, 128),
      name: item.name.slice(0, 120),
      price: cleanUnitPrice,
      quantity: cleanQty,
      note: (item.note || '').trim().slice(0, 240),
      imageUrl: item.imageUrl.startsWith('data:') ? '' : item.imageUrl.slice(0, 512),
    };

    if (item.nameAr) entry.nameAr = item.nameAr.slice(0, 120);
    if (typeof item.basePrice === 'number' && Number.isFinite(item.basePrice)) {
      entry.basePrice = roundCurrency(Math.max(0, item.basePrice));
    }
    if (
      typeof item.customizationTotal === 'number' &&
      Number.isFinite(item.customizationTotal)
    ) {
      entry.customizationTotal = roundCurrency(Math.max(0, item.customizationTotal));
    }
    if (selectedCustomizations) {
      entry.selectedCustomizations = selectedCustomizations;
    }
    if (specialInstructions) {
      entry.specialInstructions = specialInstructions;
    }
    if (item.temperature === 'Hot' || item.temperature === 'Cold') {
      entry.temperature = item.temperature;
    }
    if (
      item.milkOption === 'none' ||
      item.milkOption === 'regular' ||
      item.milkOption === 'coconut'
    ) {
      entry.milkOption = item.milkOption;
    }
    if (typeof item.milkExtraPrice === 'number' && Number.isFinite(item.milkExtraPrice)) {
      entry.milkExtraPrice = roundCurrency(Math.max(0, item.milkExtraPrice));
    }
    return entry;
  });

  const computedTotal = roundCurrency(
    sanitizedItems.reduce(
      (sum, it) => sum + Number(it.price) * Number(it.quantity),
      0,
    ),
  );
  const totalBill = roundCurrency(Math.max(0, Math.min(100000, computedTotal)));

  // Prefix concise Pickup indicator within Admin's 240-char notes cap
  const notes = rawUserNote ? `Pickup · ${rawUserNote}`.slice(0, 240) : 'Pickup';

  return {
    orderNumber,
    customerUid: cleanUid,
    customerName,
    customerContact,
    items: sanitizedItems,
    totalBill,
    status: 'Pending',
    notes,
  };
}

export class OrderRequestError extends Error {
  readonly code: string;
  readonly reasonCode?: string;

  constructor(code: string, message: string, reasonCode?: string) {
    super(message);
    this.name = 'OrderRequestError';
    this.code = code;
    this.reasonCode = reasonCode;
  }
}

export const BackendOrderError = OrderRequestError;

export interface CallableCreateOrderRequest {
  idempotencyKey: string;
  orderType: 'pickup';
  currency: 'SAR';
  lang?: Language;
  customerName: string;
  customerContact: string;
  orderNote?: string;
  items: Array<{
    itemId: string;
    quantity: number;
    temperature?: 'Hot' | 'Cold';
    specialInstructions?: string;
    selectedCustomizations?: Array<{
      groupId: string;
      optionId: string;
    }>;
  }>;
}

function fnv1aHex(input: string, seedOffset: number): string {
  let hash = (0x811c9dc5 ^ seedOffset) >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function computeDeterministicIdempotencyKey(
  checkoutFingerprint: string,
  attemptNonce: string,
): string {
  const cleanNonce = attemptNonce.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'attempt';
  const combined = `${checkoutFingerprint}::${cleanNonce}`;
  const h1 = fnv1aHex(combined, 0);
  const h2 = fnv1aHex(combined.split('').reverse().join(''), 0x9e3779b9);
  return `pm_${cleanNonce}_${h1}${h2}`.slice(0, 120);
}

export function computeStableOrderRequestId(
  customerUid: string,
  checkoutFingerprint: string,
  attemptNonce: string,
): string {
  const cleanNonce = attemptNonce.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 28) || 'attempt';
  const combined = `${customerUid.trim()}::${checkoutFingerprint}::${cleanNonce}`;
  const h1 = fnv1aHex(combined, 0);
  const h2 = fnv1aHex(combined.split('').reverse().join(''), 0x9e3779b9);
  return `req_${cleanNonce}_${h1}${h2}`.slice(0, 120);
}

export function formatOrderRequestNumber(requestId: string): string {
  const tail = requestId.replace(/^req_/, '').replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase();
  return `REQ-${tail || 'NEW'}`;
}

const VALID_REQUEST_REF_RX = /^REQ-[a-zA-Z0-9_-]{1,28}$/;

export function generateRequestReference(now = new Date()): string {
  const yy = String(now.getUTCFullYear()).slice(-2);
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(now.getUTCDate()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, 'X');
  return `REQ-${yy}${mm}${dd}-${rand}`;
}

export function canonicalizeForHash(value: unknown): string {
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
  idempotencyKey: string,
): string {
  const hash = computeDeterministicIdempotencyHash({
    customerUid: customerUid.trim(),
    idempotencyKey: idempotencyKey.trim(),
  });
  return `req_${hash}`;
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

export function buildNormalizedRequestFingerprintPayload(params: {
  customerUid: string;
  customerName: string;
  customerContact: string;
  items: OrderRequestItem[];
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

export function deriveRequestReferenceForId(requestId: string, preferred?: string): string {
  const cleanPreferred = typeof preferred === 'string' ? preferred.trim() : '';
  if (cleanPreferred && cleanPreferred.length >= 5 && cleanPreferred.length <= 32 && VALID_REQUEST_REF_RX.test(cleanPreferred)) {
    return cleanPreferred;
  }
  const deterministic = `REQ-${computeDeterministicNumericSuffix(requestId)}`;
  if (VALID_REQUEST_REF_RX.test(deterministic)) {
    return deterministic;
  }
  return formatOrderRequestNumber(requestId);
}

export function buildCallableCreateOrderPayload(
  input: CreateOrderInput & { idempotencyKey: string },
): CallableCreateOrderRequest {
  if (input.orderType !== 'pickup') {
    throw new OrderRequestError('invalid-argument', 'Palm Metric supports pickup orders only.', 'INVALID_ORDER_TYPE');
  }

  const customerName = input.customerName.trim().slice(0, 80);
  const customerContact = input.customerPhone.trim().slice(0, 80);
  const orderNote = input.orderNote?.trim().slice(0, 220) || undefined;
  const idempotencyKey = input.idempotencyKey.trim();

  if (!idempotencyKey || idempotencyKey.length < 8) {
    throw new OrderRequestError('invalid-argument', 'Invalid idempotency key.', 'INVALID_IDEMPOTENCY_KEY');
  }
  if (!customerName) {
    throw new OrderRequestError('invalid-argument', 'Customer name is required.', 'INVALID_CUSTOMER_NAME');
  }
  if (customerContact.length < 4) {
    throw new OrderRequestError('invalid-argument', 'Mobile number must be at least 4 characters.', 'INVALID_CUSTOMER_CONTACT');
  }
  if (input.items.length === 0 || input.items.length > MAX_ORDER_REQUEST_ITEMS) {
    throw new OrderRequestError(
      'invalid-argument',
      `Order must include between 1 and ${MAX_ORDER_REQUEST_ITEMS} items.`,
      'ITEMS_COUNT_OUT_OF_RANGE',
    );
  }

  return {
    idempotencyKey,
    orderType: 'pickup',
    currency: 'SAR',
    ...(input.lang ? { lang: input.lang } : {}),
    customerName,
    customerContact,
    ...(orderNote ? { orderNote } : {}),
    items: input.items.map((item) => {
      if (
        typeof item.quantity !== 'number' ||
        !Number.isFinite(item.quantity) ||
        !Number.isInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > MAX_ORDER_ITEM_QUANTITY
      ) {
        throw new OrderRequestError(
          'invalid-argument',
          `Item quantity must be a whole number between 1 and ${MAX_ORDER_ITEM_QUANTITY}.`,
          'INVALID_QUANTITY',
        );
      }
      const cleanQty = item.quantity;
      const specialInstructions = item.specialInstructions?.trim().slice(0, 160) || undefined;
      if (
        Array.isArray(item.selectedCustomizations) &&
        item.selectedCustomizations.length > MAX_ORDER_ITEM_CUSTOMIZATIONS
      ) {
        throw new OrderRequestError(
          'invalid-argument',
          `Each item can include at most ${MAX_ORDER_ITEM_CUSTOMIZATIONS} customization selections.`,
          'CUSTOMIZATIONS_COUNT_OUT_OF_RANGE',
        );
      }
      const selectedCustomizations =
        Array.isArray(item.selectedCustomizations) && item.selectedCustomizations.length > 0
          ? item.selectedCustomizations.map((sel) => ({
              groupId: String(sel.groupId || '').trim().slice(0, 80),
              optionId: String(sel.optionId || '').trim().slice(0, 80),
            }))
          : undefined;

      return {
        itemId: canonicalizeProductId(item.itemId).slice(0, 128),
        quantity: cleanQty,
        ...(item.temperature === 'Hot' || item.temperature === 'Cold'
          ? { temperature: item.temperature }
          : {}),
        ...(specialInstructions ? { specialInstructions } : {}),
        ...(selectedCustomizations ? { selectedCustomizations } : {}),
      };
    }),
  };
}

export interface CreateOrderRequestItemInput {
  itemId: string;
  name?: string;
  nameAr?: string;
  quantity: number;
  selectedSizeId?: string;
  temperature?: 'Hot' | 'Cold';
  milkOption?: 'none' | 'regular' | 'coconut';
  specialInstructions?: string;
  selectedCustomizations?: Array<{
    groupId: string;
    groupName?: string;
    optionId: string;
    optionName?: string;
  }>;
}

export interface CreateOrderRequestInput {
  requestId?: string;
  requestReference?: string;
  idempotencyKey?: string;
  attemptNonce?: string;
  orderType: OrderType;
  customerName: string;
  customerPhone: string;
  orderNote?: string;
  pickupWindow?: string;
  items: CreateOrderRequestItemInput[];
  lang?: Language;
  sourceApp?: 'customer-app-spark' | 'palm-metric-customer-preview';
}

export interface InitialCustomerAuditEntry {
  id: string;
  requestId: string;
  requestReference: string;
  action: 'submitted';
  actorUid: string;
  actorRole: 'customer';
  toStatus: 'pending_review';
  note: string;
  createdAtIso: string;
}

export interface CustomerOrderRequestWritePayload {
  requestId: string;
  requestReference: string;
  customerUid: string;
  customerName: string;
  customerContact: string;
  orderType: 'pickup';
  pickupType: 'pickup';
  currency: 'SAR';
  lang?: Language;
  notes?: string;
  orderNote?: string;
  pickupWindow?: string;
  items: OrderRequestItem[];
  status: 'pending_review';
  reviewStatus: 'unreviewed';
  requestSource: 'customer-app-spark' | 'palm-metric-customer-preview';
  sourceApp: 'customer-app-spark' | 'palm-metric-customer-preview';
  idempotencyKey?: string;
  payloadHash: string;
}

export const MAX_ORDER_REQUEST_ITEMS = 5;
export const MAX_ORDER_ITEM_CUSTOMIZATIONS = 8;
export const MAX_ORDER_ITEM_QUANTITY = MAX_ITEM_QUANTITY_CAP;
export const MAX_SPECIAL_INSTRUCTIONS_LENGTH = 160;
export const MAX_ORDER_NOTE_LENGTH = 220;

const VALID_ID_RX = /^[a-zA-Z0-9_-]{1,128}$/;
const SHORT_ID_RX = /^[a-zA-Z0-9_-]{1,60}$/;
const MAX_SELECTED_BY_GROUP_KEYS = 8;
const MAX_SELECTED_BY_GROUP_VALUES = 10;

export function buildSelectedByGroup(
  selectedCustomizations?: OrderRequestCustomizationSelection[],
): Record<string, string[]> | undefined {
  if (!Array.isArray(selectedCustomizations) || selectedCustomizations.length === 0) {
    return undefined;
  }
  const map: Record<string, string[]> = {};
  let keyCount = 0;
  for (const sel of selectedCustomizations) {
    const groupId = typeof sel?.groupId === 'string' ? sel.groupId.trim() : '';
    const optionId = typeof sel?.optionId === 'string' ? sel.optionId.trim() : '';
    if (!SHORT_ID_RX.test(groupId) || !SHORT_ID_RX.test(optionId)) {
      return undefined;
    }
    if (!Object.prototype.hasOwnProperty.call(map, groupId)) {
      if (keyCount >= MAX_SELECTED_BY_GROUP_KEYS) {
        return undefined;
      }
      map[groupId] = [];
      keyCount += 1;
    }
    if (!map[groupId].includes(optionId)) {
      if (map[groupId].length >= MAX_SELECTED_BY_GROUP_VALUES) {
        return undefined;
      }
      map[groupId].push(optionId);
    }
  }
  return keyCount > 0 ? map : undefined;
}

function inferSizeIdFromSelectionOrProduct(
  item: CreateOrderRequestItemInput,
  canonicalId: string,
): string | undefined {
  if (typeof item.selectedSizeId === 'string' && item.selectedSizeId.trim()) {
    return item.selectedSizeId.trim().slice(0, 80);
  }
  const sizeSelection = item.selectedCustomizations?.find(
    (sel) =>
      /^(size|cup[-_]?size)$/i.test(sel.groupId.trim()) ||
      /size|حجم/i.test(`${sel.groupId} ${sel.groupName ?? ''}`),
  );
  if (sizeSelection?.optionId.trim()) {
    return sizeSelection.optionId.trim().slice(0, 80);
  }
  if (canonicalId.endsWith('-small')) return 'small';
  if (canonicalId.endsWith('-large')) return 'large';
  return undefined;
}

function isMilkCustomizationSelection(sel: {
  groupId: string;
  groupName?: string;
  optionId: string;
  optionName?: string;
}): boolean {
  return (
    sel.groupId.trim() === 'legacy-milk' ||
    /milk|حليب/i.test(`${sel.groupId} ${sel.groupName ?? ''} ${sel.optionName ?? ''}`)
  );
}

function inferMilkValueFromSelection(sel: {
  optionId: string;
  optionName?: string;
}): 'regular' | 'coconut' | undefined {
  const blob = `${sel.optionId} ${sel.optionName ?? ''}`.toLowerCase();
  if (/coconut|جوز\s*الهند/.test(blob)) return 'coconut';
  if (/regular|عادي/.test(blob)) return 'regular';
  return undefined;
}

function resolveDeduplicatedLegacyMilkOption(
  item: CreateOrderRequestItemInput,
): 'none' | 'regular' | 'coconut' | undefined {
  const milkSelections = (item.selectedCustomizations ?? []).filter(
    (sel) =>
      typeof sel?.groupId === 'string' &&
      sel.groupId.trim().length > 0 &&
      typeof sel?.optionId === 'string' &&
      sel.optionId.trim().length > 0 &&
      isMilkCustomizationSelection(sel),
  );

  if (milkSelections.length > 0) {
    if (
      item.milkOption &&
      item.milkOption !== 'none'
    ) {
      const inferred = inferMilkValueFromSelection(milkSelections[0]);
      if (inferred && inferred !== item.milkOption) {
        throw new OrderRequestError(
          'invalid-argument',
          'Milk option conflicts with selected milk customization.',
          'CONFLICTING_MILK_SELECTION',
        );
      }
    }
    // Single source of truth: when selectedCustomizations already includes a milk group
    // (such as legacy-milk), omit redundant milkOption from the orderRequest item.
    return undefined;
  }

  if (
    item.milkOption === 'none' ||
    item.milkOption === 'regular' ||
    item.milkOption === 'coconut'
  ) {
    return item.milkOption;
  }
  return undefined;
}

export function buildCustomerOrderRequestPayload(
  input: CreateOrderRequestInput,
  customerUid: string,
  requestId: string,
): CustomerOrderRequestWritePayload {
  const cleanUid = typeof customerUid === 'string' ? customerUid.trim() : '';
  if (!cleanUid || cleanUid.length > 128) {
    throw new GuestFirebaseAuthUnavailableError('auth/missing-uid');
  }

  const cleanRequestId = typeof requestId === 'string' ? requestId.trim() : '';
  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(cleanRequestId)) {
    throw new OrderRequestError(
      'invalid-argument',
      'Invalid order request reference ID.',
      'INVALID_REQUEST_ID',
    );
  }

  if (input.orderType !== 'pickup') {
    throw new OrderRequestError(
      'invalid-argument',
      'Palm Metric supports pickup order requests only.',
      'INVALID_ORDER_TYPE',
    );
  }

  const customerName = typeof input.customerName === 'string' ? input.customerName.trim().slice(0, 80) : '';
  const customerContact = typeof input.customerPhone === 'string' ? input.customerPhone.trim().slice(0, 80) : '';
  const rawOrderNote = typeof input.orderNote === 'string' ? input.orderNote.trim() : '';
  if (rawOrderNote.length > MAX_ORDER_NOTE_LENGTH) {
    throw new OrderRequestError(
      'invalid-argument',
      `Order note must not exceed ${MAX_ORDER_NOTE_LENGTH} characters.`,
      'ORDER_NOTE_TOO_LONG',
    );
  }
  const orderNote = rawOrderNote || undefined;

  if (!customerName) {
    throw new OrderRequestError('invalid-argument', 'Customer name is required.', 'INVALID_CUSTOMER_NAME');
  }
  if (customerContact.length < 4) {
    throw new OrderRequestError(
      'invalid-argument',
      'Mobile number must be at least 4 characters.',
      'INVALID_CUSTOMER_CONTACT',
    );
  }
  if (
    !Array.isArray(input.items) ||
    input.items.length === 0 ||
    input.items.length > MAX_ORDER_REQUEST_ITEMS
  ) {
    throw new OrderRequestError(
      'invalid-argument',
      `Order request must include between 1 and ${MAX_ORDER_REQUEST_ITEMS} items.`,
      'ITEMS_COUNT_OUT_OF_RANGE',
    );
  }

  const sanitizedItems: OrderRequestItem[] = input.items.map((rawItem) => {
    const rawId = typeof rawItem?.itemId === 'string' ? rawItem.itemId.trim() : '';
    const canonicalId = rawId ? canonicalizeProductId(rawId).trim() : '';
    if (!canonicalId || !VALID_ID_RX.test(canonicalId)) {
      throw new OrderRequestError(
        'invalid-argument',
        'Each item in the request must have a valid product item ID.',
        'INVALID_ITEM_ID',
      );
    }

    if (
      typeof rawItem.quantity !== 'number' ||
      !Number.isFinite(rawItem.quantity) ||
      !Number.isInteger(rawItem.quantity) ||
      rawItem.quantity < 1 ||
      rawItem.quantity > MAX_ORDER_ITEM_QUANTITY
    ) {
      throw new OrderRequestError(
        'invalid-argument',
        `Item quantity must be a whole number between 1 and ${MAX_ORDER_ITEM_QUANTITY}.`,
        'INVALID_QUANTITY',
      );
    }

    if (
      Array.isArray(rawItem.selectedCustomizations) &&
      rawItem.selectedCustomizations.length > MAX_ORDER_ITEM_CUSTOMIZATIONS
    ) {
      throw new OrderRequestError(
        'invalid-argument',
        `Each item can include at most ${MAX_ORDER_ITEM_CUSTOMIZATIONS} customization selections.`,
        'CUSTOMIZATIONS_COUNT_OUT_OF_RANGE',
      );
    }

    const cleanedCustomizations = Array.isArray(rawItem.selectedCustomizations)
      ? rawItem.selectedCustomizations
          .map((sel) => ({
            groupId: typeof sel?.groupId === 'string' ? sel.groupId.trim().slice(0, 80) : '',
            optionId: typeof sel?.optionId === 'string' ? sel.optionId.trim().slice(0, 80) : '',
          }))
          .filter((sel) => sel.groupId.length > 0 && sel.optionId.length > 0)
      : undefined;

    if (
      cleanedCustomizations &&
      cleanedCustomizations.length > MAX_ORDER_ITEM_CUSTOMIZATIONS
    ) {
      throw new OrderRequestError(
        'invalid-argument',
        `Each item can include at most ${MAX_ORDER_ITEM_CUSTOMIZATIONS} customization selections.`,
        'CUSTOMIZATIONS_COUNT_OUT_OF_RANGE',
      );
    }

    const selectedCustomizations: OrderRequestCustomizationSelection[] | undefined =
      cleanedCustomizations && cleanedCustomizations.length > 0
        ? cleanedCustomizations
        : undefined;

    const selectedSizeId = inferSizeIdFromSelectionOrProduct(rawItem, canonicalId);
    const milkOption = resolveDeduplicatedLegacyMilkOption(rawItem);
    const rawSpecialInstructions =
      typeof rawItem.specialInstructions === 'string'
        ? rawItem.specialInstructions.trim()
        : '';
    if (rawSpecialInstructions.length > MAX_SPECIAL_INSTRUCTIONS_LENGTH) {
      throw new OrderRequestError(
        'invalid-argument',
        `Special instructions must not exceed ${MAX_SPECIAL_INSTRUCTIONS_LENGTH} characters.`,
        'SPECIAL_INSTRUCTIONS_TOO_LONG',
      );
    }
    const specialInstructions = rawSpecialInstructions || undefined;
    const cleanName =
      typeof rawItem.name === 'string' && rawItem.name.trim()
        ? rawItem.name.trim().slice(0, 120)
        : undefined;
    const cleanNameAr =
      typeof rawItem.nameAr === 'string' && rawItem.nameAr.trim()
        ? rawItem.nameAr.trim().slice(0, 120)
        : undefined;

    const entry: OrderRequestItem = {
      itemId: canonicalId,
      quantity: rawItem.quantity,
    };
    if (cleanName) entry.name = cleanName;
    if (cleanNameAr) entry.nameAr = cleanNameAr;
    if (selectedSizeId) entry.selectedSizeId = selectedSizeId;
    if (selectedCustomizations && selectedCustomizations.length > 0) {
      entry.selectedCustomizations = selectedCustomizations;
    }
    if (rawItem.temperature === 'Hot' || rawItem.temperature === 'Cold') {
      entry.temperature = rawItem.temperature;
    }
    if (milkOption) {
      entry.milkOption = milkOption;
    }
    if (specialInstructions) {
      entry.specialInstructions = specialInstructions;
    }

    return entry;
  });

  const requestReference = deriveRequestReferenceForId(cleanRequestId, input.requestReference);
  const pickupWindow =
    typeof input.pickupWindow === 'string' && input.pickupWindow.trim()
      ? input.pickupWindow.trim().slice(0, 80)
      : undefined;
  const resolvedSourceApp: 'customer-app-spark' | 'palm-metric-customer-preview' =
    input.sourceApp === 'palm-metric-customer-preview'
      ? 'palm-metric-customer-preview'
      : 'customer-app-spark';
  const trimmedIdempotencyKey =
    typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim()
      ? input.idempotencyKey.trim().slice(0, 128)
      : undefined;

  const payloadHash = computeDeterministicIdempotencyHash(
    buildNormalizedRequestFingerprintPayload({
      customerUid: cleanUid,
      customerName,
      customerContact,
      items: sanitizedItems,
      notes: orderNote,
      pickupWindow,
      lang: input.lang,
      sourceApp: resolvedSourceApp,
    }),
  );

  return {
    requestId: cleanRequestId,
    requestReference,
    customerUid: cleanUid,
    customerName,
    customerContact,
    orderType: 'pickup',
    pickupType: 'pickup',
    currency: 'SAR',
    ...(input.lang ? { lang: input.lang } : {}),
    ...(orderNote ? { notes: orderNote, orderNote } : {}),
    ...(pickupWindow ? { pickupWindow } : {}),
    items: sanitizedItems,
    status: 'pending_review',
    reviewStatus: 'unreviewed',
    requestSource: resolvedSourceApp,
    sourceApp: resolvedSourceApp,
    ...(trimmedIdempotencyKey ? { idempotencyKey: trimmedIdempotencyKey } : {}),
    payloadHash,
  };
}

export interface OrderRequestPersistenceAdapter {
  ensureSession: () => Promise<{ user: { uid: string } | null; errorCode?: string }>;
  getExistingRequest: (requestId: string) => Promise<DocumentData | null>;
  createRequestDoc: (requestId: string, payload: Record<string, unknown>) => Promise<void>;
  serverTimestampValue: () => unknown;
}

const defaultOrderRequestAdapter: OrderRequestPersistenceAdapter = {
  ensureSession: ensureGuestFirebaseSession,
  async getExistingRequest(requestId: string): Promise<DocumentData | null> {
    const snap = await getDoc(doc(db, 'orderRequests', requestId));
    return snap.exists() ? snap.data() : null;
  },
  async createRequestDoc(requestId: string, payload: Record<string, unknown>): Promise<void> {
    await setDoc(doc(db, 'orderRequests', requestId), payload);
  },
  serverTimestampValue: () => serverTimestamp(),
};

function normalizeFirestoreErrorCode(err: unknown): string {
  const raw =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';
  return raw.trim().toLowerCase() || 'unknown';
}

export function normalizeOrderRequestStatus(raw: unknown): OrderRequestStatus {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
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

export function formatRawUnknownStatus(rawStatus: unknown): string {
  if (rawStatus === undefined || rawStatus === null) return '';
  if (typeof rawStatus === 'string') return rawStatus.trim().slice(0, 64);
  try {
    return JSON.stringify(rawStatus).slice(0, 64);
  } catch {
    return String(rawStatus).slice(0, 64);
  }
}

export function mapOrderRequestSnapshot(id: string, data: DocumentData): OrderRequest {
  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items: OrderRequestItem[] = rawItems.map((it: DocumentData) => {
    const itemId = String(it?.itemId ?? '');
    const catalogMatch = findLocalCatalogMatch(itemId, String(it?.name ?? ''));
    const selectedCustomizations = Array.isArray(it?.selectedCustomizations)
      ? it.selectedCustomizations
          .map((sel: DocumentData) => ({
            groupId: String(sel?.groupId ?? ''),
            optionId: String(sel?.optionId ?? ''),
          }))
          .filter((sel: OrderRequestCustomizationSelection) => sel.groupId && sel.optionId)
      : undefined;

    const rawSelectedByGroup =
      it?.selectedByGroup && typeof it.selectedByGroup === 'object' && !Array.isArray(it.selectedByGroup)
        ? Object.fromEntries(
            Object.entries(it.selectedByGroup as Record<string, unknown>)
              .filter(([, vals]) => Array.isArray(vals))
              .map(([k, vals]) => [k, (vals as unknown[]).map((v) => String(v))]),
          )
        : undefined;

    return {
      itemId,
      name: it?.name ? String(it.name) : catalogMatch?.nameEn,
      nameAr: it?.nameAr ? String(it.nameAr) : catalogMatch?.nameAr,
      quantity: typeof it?.quantity === 'number' ? it.quantity : Number.NaN,
      selectedSizeId: it?.selectedSizeId ? String(it.selectedSizeId) : undefined,
      selectedCustomizations:
        selectedCustomizations && selectedCustomizations.length > 0
          ? selectedCustomizations
          : undefined,
      ...(rawSelectedByGroup && Object.keys(rawSelectedByGroup).length > 0
        ? { selectedByGroup: rawSelectedByGroup }
        : {}),
      temperature:
        it?.temperature === 'Hot' || it?.temperature === 'Cold' ? it.temperature : undefined,
      milkOption:
        it?.milkOption === 'none' ||
        it?.milkOption === 'regular' ||
        it?.milkOption === 'coconut'
          ? it.milkOption
          : undefined,
      specialInstructions: it?.specialInstructions ? String(it.specialInstructions) : undefined,
    };
  });

  const requestId = typeof data.requestId === 'string' && data.requestId ? data.requestId : id;
  const rawVerifiedPricing =
    data.verifiedPricing && typeof data.verifiedPricing === 'object'
      ? (data.verifiedPricing as OrderRequest['verifiedPricing'] & { totalSar?: unknown })
      : undefined;
  const normalizedBreakdownTotal =
    rawVerifiedPricing && typeof rawVerifiedPricing.totalBillSar === 'number'
      ? rawVerifiedPricing.totalBillSar
      : rawVerifiedPricing && typeof rawVerifiedPricing.totalSar === 'number'
        ? rawVerifiedPricing.totalSar
        : undefined;
  const verifiedTotalSar =
    typeof data.verifiedTotalSar === 'number' && Number.isFinite(data.verifiedTotalSar)
      ? data.verifiedTotalSar
      : normalizedBreakdownTotal;
  const verifiedPricing = rawVerifiedPricing
    ? ({
        ...rawVerifiedPricing,
        ...(normalizedBreakdownTotal !== undefined
          ? {
              totalSar: normalizedBreakdownTotal,
              totalBillSar: normalizedBreakdownTotal,
            }
          : {}),
      } as OrderRequest['verifiedPricing'])
    : undefined;

  const requestReference =
    typeof data.requestReference === 'string' && data.requestReference.trim()
      ? data.requestReference.trim()
      : undefined;

  const status = normalizeOrderRequestStatus(data.status);
  const rawStatus = status === 'unknown' ? formatRawUnknownStatus(data.status) : '';
  const parsedReviewStatus: OrderRequestReviewStatus | undefined =
    data.reviewStatus === 'unreviewed' ||
    data.reviewStatus === 'in_review' ||
    data.reviewStatus === 'verified' ||
    data.reviewStatus === 'needs_attention' ||
    data.reviewStatus === 'approved' ||
    data.reviewStatus === 'rejected'
      ? (data.reviewStatus as OrderRequestReviewStatus)
      : undefined;

  return {
    id,
    requestId,
    ...(requestReference ? { requestReference } : {}),
    requestNumber: requestReference ?? formatOrderRequestNumber(requestId),
    customerUid: String(data.customerUid ?? ''),
    customerName: String(data.customerName ?? 'Guest'),
    customerContact: String(data.customerContact ?? ''),
    orderType: 'pickup',
    pickupType: 'pickup',
    currency: 'SAR',
    lang: data.lang === 'ar' || data.lang === 'en' ? data.lang : undefined,
    ...(typeof data.notes === 'string' && data.notes.trim() ? { notes: data.notes.trim() } : {}),
    orderNote: data.orderNote
      ? String(data.orderNote)
      : data.notes
        ? String(data.notes)
        : undefined,
    ...(typeof data.pickupWindow === 'string' && data.pickupWindow.trim()
      ? { pickupWindow: data.pickupWindow.trim() }
      : {}),
    items,
    status,
    ...(status === 'unknown' && rawStatus ? { rawStatus } : {}),
    reviewStatus: status === 'unknown' ? 'needs_attention' : parsedReviewStatus,
    requestSource: data.requestSource
      ? String(data.requestSource)
      : data.sourceApp
        ? String(data.sourceApp)
        : undefined,
    sourceApp: data.sourceApp ? String(data.sourceApp) : undefined,
    idempotencyKey:
      typeof data.idempotencyKey === 'string' && data.idempotencyKey.trim()
        ? data.idempotencyKey.trim()
        : undefined,
    payloadHash:
      typeof data.payloadHash === 'string' && data.payloadHash.trim()
        ? data.payloadHash.trim()
        : undefined,
    reviewedBy: data.reviewedBy ? String(data.reviewedBy) : undefined,
    reviewedAtMs: extractTimestampMs(data.reviewedAt),
    verifiedBy: data.verifiedBy ? String(data.verifiedBy) : undefined,
    verifiedAtMs: extractTimestampMs(data.verifiedAt),
    verifiedTotalSar,
    verifiedPricing,
    approvedBy: data.approvedBy ? String(data.approvedBy) : undefined,
    approvedAtMs: extractTimestampMs(data.approvedAt),
    approvedOrderId: data.approvedOrderId ? String(data.approvedOrderId) : undefined,
    approvedOrderNumber: data.approvedOrderNumber ? String(data.approvedOrderNumber) : undefined,
    rejectedBy: data.rejectedBy ? String(data.rejectedBy) : undefined,
    rejectedAtMs: extractTimestampMs(data.rejectedAt),
    rejectionReason: data.rejectionReason ? String(data.rejectionReason) : undefined,
    createdAtMs: extractTimestampMs(data.createdAt),
    updatedAtMs: extractTimestampMs(data.updatedAt),
  };
}

function resolveExistingRequestPayloadHash(
  existingRaw: DocumentData,
  fallbackSourceApp: string,
): string {
  if (typeof existingRaw.payloadHash === 'string' && existingRaw.payloadHash.trim()) {
    return existingRaw.payloadHash.trim();
  }
  return computeDeterministicIdempotencyHash(
    buildNormalizedRequestFingerprintPayload({
      customerUid: String(existingRaw.customerUid || ''),
      customerName: String(existingRaw.customerName || ''),
      customerContact: String(existingRaw.customerContact || ''),
      items: Array.isArray(existingRaw.items)
        ? (existingRaw.items as OrderRequestItem[])
        : [],
      notes:
        typeof existingRaw.notes === 'string'
          ? existingRaw.notes
          : typeof existingRaw.orderNote === 'string'
            ? existingRaw.orderNote
            : undefined,
      pickupWindow:
        typeof existingRaw.pickupWindow === 'string' ? existingRaw.pickupWindow : undefined,
      clientEstimatedTotal:
        typeof existingRaw.clientEstimatedTotal === 'number'
          ? existingRaw.clientEstimatedTotal
          : undefined,
      lang:
        existingRaw.lang === 'ar' || existingRaw.lang === 'en' ? existingRaw.lang : undefined,
      sourceApp: String(
        existingRaw.sourceApp || existingRaw.requestSource || fallbackSourceApp,
      ),
    }),
  );
}

function verifyExistingRequestOrThrow(
  requestId: string,
  existingRaw: DocumentData,
  realUid: string,
  expectedPayloadHash: string,
  fallbackSourceApp: string,
): OrderRequest {
  if (String(existingRaw.customerUid ?? '') !== realUid) {
    throw new OrderRequestError(
      'permission-denied',
      `Order request "${requestId}" belongs to another customer and cannot be overwritten.`,
      'REQUEST_ID_CONFLICT',
    );
  }
  const existingHash = resolveExistingRequestPayloadHash(existingRaw, fallbackSourceApp);
  if (existingHash !== expectedPayloadHash) {
    throw new OrderRequestError(
      'already-exists',
      `Order request "${requestId}" already exists with a different payload.`,
      'IDEMPOTENCY_PAYLOAD_MISMATCH',
    );
  }
  return {
    ...mapOrderRequestSnapshot(requestId, existingRaw),
    duplicatePrevented: true,
    idempotentReplay: true,
  };
}

export async function submitCustomerOrderRequest(
  input: CreateOrderRequestInput,
  adapter: OrderRequestPersistenceAdapter = defaultOrderRequestAdapter,
): Promise<OrderRequest> {
  const session = await adapter.ensureSession();
  const realUid = session.user?.uid;
  if (!realUid) {
    throw new GuestFirebaseAuthUnavailableError(session.errorCode);
  }

  const fingerprint = `${input.customerPhone.trim()}::${input.items
    .map((i) => `${canonicalizeProductId(i.itemId)}x${i.quantity}`)
    .join(',')}`;
  const trimmedIdempotencyKey =
    typeof input.idempotencyKey === 'string' && input.idempotencyKey.trim()
      ? input.idempotencyKey.trim().slice(0, 128)
      : undefined;
  const requestId =
    input.requestId && /^[a-zA-Z0-9_-]{8,128}$/.test(input.requestId.trim())
      ? input.requestId.trim()
      : trimmedIdempotencyKey
        ? deriveDeterministicRequestId(realUid, trimmedIdempotencyKey)
        : computeStableOrderRequestId(
            realUid,
            fingerprint,
            input.attemptNonce || `r_${Date.now().toString(36)}`,
          );

  const payload = buildCustomerOrderRequestPayload(input, realUid, requestId);

  let existingBeforeWrite: DocumentData | null = null;
  try {
    existingBeforeWrite = await adapter.getExistingRequest(requestId);
  } catch {
    // Proceed cleanly to write attempt if pre-read fails (e.g. strict offline / get-rule on missing doc)
  }
  if (existingBeforeWrite) {
    return verifyExistingRequestOrThrow(
      requestId,
      existingBeforeWrite,
      realUid,
      payload.payloadHash,
      payload.sourceApp,
    );
  }

  const firestoreDoc: Record<string, unknown> = {
    ...payload,
    createdAt: adapter.serverTimestampValue(),
    updatedAt: adapter.serverTimestampValue(),
  };

  try {
    await adapter.createRequestDoc(requestId, firestoreDoc);
    const nowMs = Date.now();
    return {
      ...payload,
      id: requestId,
      requestReference: payload.requestReference,
      requestNumber: payload.requestReference || formatOrderRequestNumber(requestId),
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
      duplicatePrevented: false,
      idempotentReplay: false,
    };
  } catch (err) {
    if (err instanceof OrderRequestError || err instanceof GuestFirebaseAuthUnavailableError) {
      throw err;
    }

    const code = normalizeFirestoreErrorCode(err);
    const rawMsg = err instanceof Error ? err.message.toLowerCase() : '';
    const isCollisionOrDenied =
      code.includes('already-exists') ||
      code.includes('permission-denied') ||
      rawMsg.includes('already exists') ||
      rawMsg.includes('permission');

    if (isCollisionOrDenied) {
      let existingAfterRace: DocumentData | null = null;
      try {
        existingAfterRace = await adapter.getExistingRequest(requestId);
      } catch {
        throw new OrderRequestError(
          'already-exists',
          `Order request "${requestId}" already exists under another customer or cannot be accessed.`,
          'REQUEST_ID_CONFLICT',
        );
      }
      if (existingAfterRace) {
        return verifyExistingRequestOrThrow(
          requestId,
          existingAfterRace,
          realUid,
          payload.payloadHash,
          payload.sourceApp,
        );
      }
    }

    const message =
      err instanceof Error && err.message ? err.message : 'Unable to submit order request.';
    throw new OrderRequestError(code, message);
  }
}

export function mapOrderSnapshot(id: string, data: DocumentData): Order {
  const normalizedStatus = normalizeOrderStatus(data.status);

  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items: OrderLineItem[] = rawItems.map((it: DocumentData) => {
    const selectedCustomizations = Array.isArray(it.selectedCustomizations)
      ? (it.selectedCustomizations as SelectedCustomizationItem[])
      : undefined;
    const itemSummaryParts: string[] = [];
    if (it.note) {
      itemSummaryParts.push(String(it.note));
    } else {
      if (it.temperature) itemSummaryParts.push(String(it.temperature));
      if (it.milkOption === 'coconut') {
        itemSummaryParts.push(
          typeof it.milkExtraPrice === 'number' && it.milkExtraPrice > 0
            ? `Coconut Milk (+${it.milkExtraPrice} ﷼)`
            : 'Coconut Milk',
        );
      } else if (it.milkOption === 'regular') {
        itemSummaryParts.push('Regular Milk');
      }
      if (selectedCustomizations && selectedCustomizations.length > 0) {
        itemSummaryParts.push(
          selectedCustomizations.map((c) => c.optionName).join(', '),
        );
      }
      if (it.specialInstructions) {
        itemSummaryParts.push(String(it.specialInstructions));
      }
    }

    return {
      itemId: String(it.itemId ?? ''),
      name: String(it.name ?? 'Item'),
      nameAr: it.nameAr ? String(it.nameAr) : undefined,
      price: Number(it.price ?? 0),
      basePrice: typeof it.basePrice === 'number' ? it.basePrice : undefined,
      customizationTotal:
        typeof it.customizationTotal === 'number' ? it.customizationTotal : undefined,
      quantity: Number(it.quantity ?? 1),
      selectedCustomizations,
      specialInstructions: it.specialInstructions ? String(it.specialInstructions) : undefined,
      note: itemSummaryParts.filter(Boolean).join(' · '),
      imageUrl: String(it.imageUrl ?? ''),
      temperature:
        it.temperature === 'Hot' || it.temperature === 'Cold' ? it.temperature : undefined,
      milkOption:
        it.milkOption === 'none' ||
        it.milkOption === 'regular' ||
        it.milkOption === 'coconut'
          ? it.milkOption
          : undefined,
      milkExtraPrice:
        typeof it.milkExtraPrice === 'number' ? it.milkExtraPrice : undefined,
    };
  });

  const hasHistoricalDelivery =
    data.orderType === 'delivery' || Boolean(data.deliveryLocation) || Boolean(data.mapsLink);

  const rawNotes = data.notes
    ? String(data.notes)
    : data.orderNote
      ? String(data.orderNote)
      : undefined;
  const cleanedOrderNote =
    rawNotes === 'Pickup'
      ? undefined
      : rawNotes?.startsWith('Pickup · ')
        ? rawNotes.slice('Pickup · '.length).trim() || undefined
        : rawNotes;

  return {
    id,
    orderNumber: String(data.orderNumber ?? id.slice(0, 8).toUpperCase()),
    customerUid: data.customerUid ? String(data.customerUid) : undefined,
    orderType: hasHistoricalDelivery ? 'delivery' : 'pickup',
    customerName: String(data.customerName ?? 'Guest'),
    customerPhone: String(data.customerContact ?? data.customerPhone ?? ''),
    deliveryLocation: data.deliveryLocation ? String(data.deliveryLocation) : undefined,
    mapsLink: data.mapsLink ? String(data.mapsLink) : undefined,
    orderNote: cleanedOrderNote,
    items,
    subtotal: typeof data.subtotal === 'number' ? data.subtotal : undefined,
    discountTotal: typeof data.discountTotal === 'number' ? data.discountTotal : undefined,
    taxTotal: typeof data.taxTotal === 'number' ? data.taxTotal : undefined,
    total: Number(data.totalBill ?? data.total ?? 0),
    currency: data.currency === 'SAR' ? 'SAR' : undefined,
    pricingVersion: typeof data.pricingVersion === 'number' ? data.pricingVersion : undefined,
    sourceRequestId: data.sourceRequestId ? String(data.sourceRequestId) : undefined,
    requestReference:
      typeof data.requestReference === 'string' && data.requestReference.trim()
        ? data.requestReference.trim()
        : undefined,
    paymentMethod: data.paymentMethod === 'pay_on_pickup' ? 'pay_on_pickup' : undefined,
    paymentStatus:
      data.paymentStatus === 'paid' || data.paymentStatus === 'unpaid'
        ? data.paymentStatus
        : undefined,
    approvedBy: data.approvedBy ? String(data.approvedBy) : undefined,
    approvedAtMs: extractTimestampMs(data.approvedAt),
    cancelledBy: typeof data.cancelledBy === 'string' && data.cancelledBy ? data.cancelledBy : undefined,
    cancelledByEmail:
      typeof data.cancelledByEmail === 'string' && data.cancelledByEmail
        ? data.cancelledByEmail
        : undefined,
    cancelledAtMs: extractTimestampMs(data.cancelledAt),
    cancellationReason:
      typeof data.cancellationReason === 'string' && data.cancellationReason.trim()
        ? data.cancellationReason.trim()
        : undefined,
    stockRestored: typeof data.stockRestored === 'boolean' ? data.stockRestored : undefined,
    reconciliationStatus:
      data.reconciliationStatus === 'reconciliation_completed' ||
      data.reconciliationStatus === 'inventory_reconciliation_pending'
        ? (data.reconciliationStatus as OrderReconciliationStatus)
        : undefined,
    status: normalizedStatus,
    createdAtMs: extractTimestampMs(data.createdAt),
    updatedAtMs: extractTimestampMs(data.updatedAt),
  };
}

export function subscribeOrder(
  orderId: string,
  onData: (order: Order | null) => void,
  onError: (err: Error) => void,
): () => void {
  if (!auth.currentUser) {
    onData(null);
    return () => {};
  }

  const path = `orders/${orderId}`;
  const orderDocRef = doc(db, 'orders', orderId);

  return onSnapshot(
    orderDocRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onData(null);
        return;
      }
      onData(mapOrderSnapshot(snapshot.id, snapshot.data()));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeCustomerOrders(
  customerUid: string,
  onData: (orders: Order[]) => void,
  onError?: (err: Error) => void,
): () => void {
  if (!customerUid) {
    onData([]);
    return () => {};
  }

  const ordersQuery = query(collection(db, 'orders'), where('customerUid', '==', customerUid));

  return onSnapshot(
    ordersQuery,
    (snapshot) => {
      const list = snapshot.docs
        .map((d) => mapOrderSnapshot(d.id, d.data()))
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'orders');
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeOrderRequest(
  requestId: string,
  onData: (request: OrderRequest | null) => void,
  onError: (err: Error) => void,
): () => void {
  if (!auth.currentUser || !requestId) {
    onData(null);
    return () => {};
  }

  const path = `orderRequests/${requestId}`;
  const reqDocRef = doc(db, 'orderRequests', requestId);

  return onSnapshot(
    reqDocRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onData(null);
        return;
      }
      onData(mapOrderRequestSnapshot(snapshot.id, snapshot.data()));
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeCustomerOrderRequests(
  customerUid: string,
  onData: (requests: OrderRequest[]) => void,
  onError?: (err: Error) => void,
): () => void {
  if (!customerUid) {
    onData([]);
    return () => {};
  }

  const requestsQuery = query(
    collection(db, 'orderRequests'),
    where('customerUid', '==', customerUid),
  );

  return onSnapshot(
    requestsQuery,
    (snapshot) => {
      const list = snapshot.docs
        .map((d) => mapOrderRequestSnapshot(d.id, d.data()))
        .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
      onData(list);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, 'orderRequests');
      } catch (wrapped) {
        onError?.(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function fetchCustomerOrdersOnce(customerUid: string): Promise<Order[]> {
  if (!customerUid) return [];
  try {
    const ordersQuery = query(
      collection(db, 'orders'),
      where('customerUid', '==', customerUid),
    );
    const snapshot = await getDocs(ordersQuery);
    return snapshot.docs
      .map((d) => mapOrderSnapshot(d.id, d.data()))
      .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'orders');
    return [];
  }
}

export async function fetchCustomerOrderRequestsOnce(
  customerUid: string,
): Promise<OrderRequest[]> {
  if (!customerUid) return [];
  try {
    const requestsQuery = query(
      collection(db, 'orderRequests'),
      where('customerUid', '==', customerUid),
    );
    const snapshot = await getDocs(requestsQuery);
    return snapshot.docs
      .map((d) => mapOrderRequestSnapshot(d.id, d.data()))
      .sort((a, b) => (b.createdAtMs ?? 0) - (a.createdAtMs ?? 0));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'orderRequests');
    return [];
  }
}

const SEED_ALLOWED_CATEGORIES = new Set([
  'Coffee of the Day',
  'V60',
  'Espresso',
  'Matcha',
  'Specialty',
  'Cold Drinks',
  'Food',
  'Coffee',
  'Desserts',
]);

export function resolveSeedCategoryInfo(categoryId: string): {
  category: string;
  categoryId: string;
  categoryAr?: string;
} {
  const catObj = CATEGORIES.find((c) => c.id === categoryId);
  const category =
    catObj && SEED_ALLOWED_CATEGORIES.has(catObj.en) ? catObj.en : 'Specialty';
  return {
    category,
    categoryId: catObj ? catObj.id : categoryId,
    ...(catObj?.ar ? { categoryAr: catObj.ar } : {}),
  };
}

export function buildStarterMenuSeedDoc(
  item: (typeof MENU_ITEMS)[number],
  index: number,
  ts: unknown,
): Record<string, unknown> {
  const { category, categoryId, categoryAr } = resolveSeedCategoryInfo(item.categoryId);
  return {
    name: item.nameEn.slice(0, 80),
    nameEn: item.nameEn.slice(0, 140),
    nameAr: item.nameAr.slice(0, 140),
    category,
    categoryId,
    ...(categoryAr ? { categoryAr } : {}),
    price: item.price,
    description: '',
    inStock: true,
    imageUrl: '',
    storagePath: '',
    order: index,
    ...(typeof item.supportsTemp === 'boolean' ? { supportsTemp: item.supportsTemp } : {}),
    ...(item.origin ? { origin: item.origin } : {}),
    ...(item.originAr ? { originAr: item.originAr } : {}),
    ...(item.country ? { country: item.country } : {}),
    ...(item.countryAr ? { countryAr: item.countryAr } : {}),
    createdAt: ts,
    updatedAt: ts,
  };
}

/**
 * Non-destructive starter catalog merge rule for existing Admin-managed docs:
 * - Never overwrites price, inStock, availability booleans, stockQuantity, stockCount,
 *   description, imageUrl, storagePath, createdAt, or an explicit Admin-set category/name.
 * - Only backfills missing non-destructive identity/localization metadata fields.
 * - Returns null when all identity metadata is already present (strictly idempotent no-op).
 */
export function buildStarterMenuSafeMergePatch(
  item: (typeof MENU_ITEMS)[number],
  index: number,
  existing: DocumentData,
  ts: unknown,
): Record<string, unknown> | null {
  const { category, categoryId, categoryAr } = resolveSeedCategoryInfo(item.categoryId);
  const patch: Record<string, unknown> = {};

  if (!parseOptionalString(existing.nameEn)) {
    patch.nameEn = item.nameEn.slice(0, 140);
  }
  if (!parseOptionalString(existing.nameAr)) {
    patch.nameAr = item.nameAr.slice(0, 140);
  }

  const existingCategory = parseOptionalString(existing.category);
  const matchesCanonicalCategory =
    !existingCategory ||
    existingCategory.toLowerCase() === category.toLowerCase() ||
    existingCategory.toLowerCase() === categoryId.toLowerCase();

  if (!existingCategory) {
    patch.category = category;
  }
  if (matchesCanonicalCategory) {
    if (!parseOptionalString(existing.categoryId)) {
      patch.categoryId = categoryId;
    }
    if (categoryAr && !parseOptionalString(existing.categoryAr)) {
      patch.categoryAr = categoryAr;
    }
  }

  if (typeof item.supportsTemp === 'boolean' && typeof existing.supportsTemp !== 'boolean') {
    patch.supportsTemp = item.supportsTemp;
  }
  if (typeof existing.order !== 'number') {
    patch.order = index;
  }
  if (item.origin && !parseOptionalString(existing.origin)) {
    patch.origin = item.origin;
  }
  if (item.originAr && !parseOptionalString(existing.originAr)) {
    patch.originAr = item.originAr;
  }
  if (item.country && !parseOptionalString(existing.country)) {
    patch.country = item.country;
  }
  if (item.countryAr && !parseOptionalString(existing.countryAr)) {
    patch.countryAr = item.countryAr;
  }

  if (Object.keys(patch).length === 0) {
    return null;
  }

  patch.updatedAt = ts;
  return patch;
}

export interface MenuSeedWriteOperation {
  itemId: string;
  mode: 'create' | 'merge';
  payload: Record<string, unknown>;
}

export function planPalmMetricMenuSeed(
  existingDocsById: ReadonlyMap<string, DocumentData | null | undefined>,
  ts: unknown,
): MenuSeedWriteOperation[] {
  const operations: MenuSeedWriteOperation[] = [];
  MENU_ITEMS.forEach((item, index) => {
    const existing = existingDocsById.get(item.id);
    if (!existing) {
      operations.push({
        itemId: item.id,
        mode: 'create',
        payload: buildStarterMenuSeedDoc(item, index, ts),
      });
      return;
    }
    const patch = buildStarterMenuSafeMergePatch(item, index, existing, ts);
    if (patch) {
      operations.push({
        itemId: item.id,
        mode: 'merge',
        payload: patch,
      });
    }
  });
  return operations;
}

export interface MenuSeedStoreAdapter {
  getMenuDocs(itemIds: string[]): Promise<Map<string, DocumentData | null>>;
  applyOperations(operations: MenuSeedWriteOperation[]): Promise<void>;
  serverTimestamp(): unknown;
}

const defaultMenuSeedAdapter: MenuSeedStoreAdapter = {
  async getMenuDocs(itemIds: string[]) {
    const entries = await Promise.all(
      itemIds.map(async (id) => {
        const snap = await getDoc(doc(db, 'menu', id));
        return [id, snap.exists() ? snap.data() : null] as const;
      }),
    );
    return new Map(entries);
  },
  async applyOperations(operations: MenuSeedWriteOperation[]) {
    if (operations.length === 0) return;
    const batch = writeBatch(db);
    for (const op of operations) {
      const ref = doc(db, 'menu', op.itemId);
      if (op.mode === 'merge') {
        batch.set(ref, op.payload, { merge: true });
      } else {
        batch.set(ref, op.payload);
      }
    }
    await batch.commit();
  },
  serverTimestamp() {
    return serverTimestamp();
  },
};

export async function seedPalmMetricMenuForAdmin(
  adapter: MenuSeedStoreAdapter = defaultMenuSeedAdapter,
): Promise<void> {
  try {
    const existingDocsById = await adapter.getMenuDocs(MENU_ITEMS.map((item) => item.id));
    const operations = planPalmMetricMenuSeed(existingDocsById, adapter.serverTimestamp());
    if (operations.length === 0) return;
    await adapter.applyOperations(operations);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'menu');
  }
}
