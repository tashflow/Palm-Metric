import { MenuCategory, VALIDATION_LIMITS } from '../types';

export interface DefaultMenuSeedItem {
  id: string;
  name: string;
  category: MenuCategory;
  price: number;
  description: string;
}

export const COFFEE_OF_THE_DAY_CATEGORY = 'Coffee of the Day' as const;

export const PALM_METRIC_MENU: DefaultMenuSeedItem[] = [
  // V60
  {
    id: 'v60-ethiopia-hot-cold',
    name: 'Ethiopia Hot / Cold',
    category: 'V60',
    price: 12,
    description: 'Hand-poured single-origin Ethiopian filter coffee served hot or over ice.',
  },
  {
    id: 'v60-colombia-hot-cold',
    name: 'Colombia Hot / Cold',
    category: 'V60',
    price: 12,
    description: 'Balanced Colombian single-origin pour-over served hot or chilled.',
  },
  {
    id: 'v60-yemen-hot-cold',
    name: 'Yemen Hot / Cold',
    category: 'V60',
    price: 15,
    description: 'Distinctive Yemeni heirloom pour-over with warm spice notes, hot or cold.',
  },

  // Espresso
  {
    id: 'espresso-flat-white',
    name: 'Flat White',
    category: 'Espresso',
    price: 14,
    description: 'Double ristretto espresso with velvety steamed microfoam.',
  },
  {
    id: 'espresso-cappuccino',
    name: 'Cappuccino',
    category: 'Espresso',
    price: 14,
    description: 'Rich espresso balanced with steamed milk and dense textured foam.',
  },

  // Matcha
  {
    id: 'matcha-palm-regular-milk',
    name: 'Palm Matcha (Regular milk)',
    category: 'Matcha',
    price: 19,
    description: 'Signature Palm Metric ceremonial matcha whisked with fresh regular milk.',
  },
  {
    id: 'matcha-palm-coconut-milk',
    name: 'Palm Matcha (Coconut milk)',
    category: 'Matcha',
    price: 19,
    description: 'Signature Palm Metric ceremonial matcha whisked with creamy coconut milk.',
  },
  {
    id: 'matcha-iced',
    name: 'Iced Matcha',
    category: 'Matcha',
    price: 17,
    description: 'Chilled ceremonial-grade matcha poured over ice and milk.',
  },

  // Specialty
  {
    id: 'specialty-iced-spanish-latte',
    name: 'Iced Spanish Latte',
    category: 'Specialty',
    price: 16,
    description: 'Chilled double espresso layered with cold milk and sweetened condensed cream.',
  },
  {
    id: 'specialty-iced-white-mocha',
    name: 'Iced White Mocha',
    category: 'Specialty',
    price: 17,
    description: 'Chilled espresso blended with white chocolate sauce and cold milk over ice.',
  },

  // Cold Drinks
  {
    id: 'cold-hibiscus-small',
    name: 'Hibiscus Small',
    category: 'Cold Drinks',
    price: 8,
    description: 'Refreshing chilled floral hibiscus infusion served in a small cup.',
  },
  {
    id: 'cold-hibiscus-large',
    name: 'Hibiscus Large',
    category: 'Cold Drinks',
    price: 10,
    description: 'Refreshing chilled floral hibiscus infusion served in a large cup.',
  },
  {
    id: 'cold-iced-tea-peach',
    name: 'Iced Tea Peach',
    category: 'Cold Drinks',
    price: 10,
    description: 'Crisp brewed iced tea infused with ripe peach.',
  },

  // Food
  {
    id: 'food-palm-muffin',
    name: 'Palm Muffin',
    category: 'Food',
    price: 9,
    description: 'House-baked signature Palm Metric muffin.',
  },
  {
    id: 'food-cookies',
    name: 'Cookies',
    category: 'Food',
    price: 10,
    description: 'Freshly baked artisanal cookies with crisp edges and soft center.',
  },
  {
    id: 'food-golden-crown',
    name: 'Golden Crown',
    category: 'Food',
    price: 18,
    description: 'Flaky laminated pastry baked golden and delicately glazed.',
  },
  {
    id: 'food-pudding',
    name: 'Pudding',
    category: 'Food',
    price: 16,
    description: 'Smooth, rich house-crafted dessert pudding.',
  },
  {
    id: 'food-croissant',
    name: 'Croissant',
    category: 'Food',
    price: 6,
    description: 'Classic French-butter croissant baked fresh daily.',
  },
];

export interface DefaultCategorySeed {
  id: string;
  key: string;
  nameEn: string;
  nameAr: string;
  sortOrder: number;
  allowMilkOption: boolean;
  allowTemperature: boolean;
}

export interface CustomerIdentityASkuEntry {
  id: string;
  category: MenuCategory;
  seededByDefault: boolean;
  unreconciledFields: readonly string[];
}

export const UNRECONCILED_IDENTITY_A_SKU_FIELDS = [
  'price',
  'name',
  'nameAr',
  'description',
  'descriptionAr',
  'stockQuantity',
  'origin',
  'country',
] as const;

export const CUSTOMER_IDENTITY_A_SKUS: readonly CustomerIdentityASkuEntry[] = [
  ...PALM_METRIC_MENU.map((item) => ({
    id: item.id,
    category: item.category,
    seededByDefault: true,
    unreconciledFields: [] as const,
  })),
  {
    id: 'cotd-small',
    category: COFFEE_OF_THE_DAY_CATEGORY,
    seededByDefault: false,
    unreconciledFields: UNRECONCILED_IDENTITY_A_SKU_FIELDS,
  },
  {
    id: 'cotd-large',
    category: COFFEE_OF_THE_DAY_CATEGORY,
    seededByDefault: false,
    unreconciledFields: UNRECONCILED_IDENTITY_A_SKU_FIELDS,
  },
];

const CUSTOMER_IDENTITY_A_SKU_BY_ID = new Map<string, CustomerIdentityASkuEntry>(
  CUSTOMER_IDENTITY_A_SKUS.map((entry) => [entry.id, entry])
);

export function isRecognizedCustomerIdentityASku(itemId: string): boolean {
  return CUSTOMER_IDENTITY_A_SKU_BY_ID.has(itemId.trim());
}

export function getCustomerIdentityASkuEntry(
  itemId: string
): CustomerIdentityASkuEntry | undefined {
  return CUSTOMER_IDENTITY_A_SKU_BY_ID.get(itemId.trim());
}

export function buildNonDestructiveMenuSeedPlan(
  existingIds: Set<string>
): DefaultMenuSeedItem[] {
  return PALM_METRIC_MENU.filter((item) => !existingIds.has(item.id));
}

export const MENU_DOCUMENT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

export type MenuCreateValidationErrorCode =
  | 'INVALID_DOCUMENT_ID'
  | 'DUPLICATE_DOCUMENT_ID'
  | 'CATEGORY_MISMATCH'
  | 'MISSING_AUTHORITATIVE_METADATA'
  | 'INVALID_PRICE'
  | 'INVALID_STOCK';

export class MenuCreateValidationError extends Error {
  readonly code: MenuCreateValidationErrorCode;

  constructor(code: MenuCreateValidationErrorCode, message: string) {
    super(message);
    this.name = 'MenuCreateValidationError';
    this.code = code;
  }
}

export interface AdminMenuCreateInput {
  customDocumentId?: string;
  existingDocumentIds?: Iterable<string>;
  name: string;
  nameAr?: string;
  category: MenuCategory;
  price: unknown;
  description: string;
  descriptionAr?: string;
  inStock: boolean;
  stockQuantity?: unknown;
  imageUrl?: string;
  storagePath?: string;
  allowMilkOption?: boolean;
  coconutMilkPrice?: number;
  allowTemperature?: boolean;
}

export interface PreparedMenuCreateResult {
  documentId: string | null;
  payload: Record<string, unknown>;
}

export function getUnseededRecognizedSkus(
  existingIds: Set<string>
): readonly CustomerIdentityASkuEntry[] {
  return CUSTOMER_IDENTITY_A_SKUS.filter(
    (entry) => !entry.seededByDefault && !existingIds.has(entry.id)
  );
}

export function prepareMenuItemCreatePayload(
  input: AdminMenuCreateInput
): PreparedMenuCreateResult {
  const rawCustomId = typeof input.customDocumentId === 'string'
    ? input.customDocumentId.trim()
    : '';
  const documentId = rawCustomId || null;

  if (documentId !== null) {
    if (!MENU_DOCUMENT_ID_PATTERN.test(documentId)) {
      throw new MenuCreateValidationError(
        'INVALID_DOCUMENT_ID',
        'Custom SKU / Document ID must be 1–128 characters using letters, numbers, "_" or "-".'
      );
    }
    const existing = new Set<string>(input.existingDocumentIds ?? []);
    if (existing.has(documentId)) {
      throw new MenuCreateValidationError(
        'DUPLICATE_DOCUMENT_ID',
        `Menu product "${documentId}" already exists. Edit the existing product instead of overwriting it.`
      );
    }
  }

  const trimmedName = typeof input.name === 'string' ? input.name.trim() : '';
  const trimmedNameAr = typeof input.nameAr === 'string' ? input.nameAr.trim() : '';
  const trimmedCategory = typeof input.category === 'string' ? input.category.trim() : '';
  const trimmedDescription =
    typeof input.description === 'string' ? input.description.trim() : '';
  const trimmedDescriptionAr =
    typeof input.descriptionAr === 'string' ? input.descriptionAr.trim() : '';
  const trimmedImageUrl =
    typeof input.imageUrl === 'string' ? input.imageUrl.trim() : '';
  const trimmedStoragePath =
    typeof input.storagePath === 'string' ? input.storagePath.trim() : '';

  if (
    !trimmedName ||
    trimmedName.length > VALIDATION_LIMITS.menuItem.nameMaxLength
  ) {
    throw new MenuCreateValidationError(
      'MISSING_AUTHORITATIVE_METADATA',
      `Item name must be 1–${VALIDATION_LIMITS.menuItem.nameMaxLength} characters.`
    );
  }
  if (trimmedNameAr.length > VALIDATION_LIMITS.menuItem.nameMaxLength) {
    throw new MenuCreateValidationError(
      'MISSING_AUTHORITATIVE_METADATA',
      `Arabic item name cannot exceed ${VALIDATION_LIMITS.menuItem.nameMaxLength} characters.`
    );
  }
  if (
    !trimmedCategory ||
    trimmedCategory.length > VALIDATION_LIMITS.menuItem.categoryMaxLength
  ) {
    throw new MenuCreateValidationError(
      'MISSING_AUTHORITATIVE_METADATA',
      'A valid category is required.'
    );
  }
  if (trimmedDescription.length > VALIDATION_LIMITS.menuItem.descriptionMaxLength) {
    throw new MenuCreateValidationError(
      'MISSING_AUTHORITATIVE_METADATA',
      `Description cannot exceed ${VALIDATION_LIMITS.menuItem.descriptionMaxLength} characters.`
    );
  }
  if (trimmedImageUrl.toLowerCase().startsWith('data:')) {
    throw new MenuCreateValidationError(
      'MISSING_AUTHORITATIVE_METADATA',
      'Inline data: image URLs are not permitted.'
    );
  }

  const recognizedEntry = documentId ? getCustomerIdentityASkuEntry(documentId) : undefined;
  if (recognizedEntry) {
    if (trimmedCategory !== recognizedEntry.category) {
      throw new MenuCreateValidationError(
        'CATEGORY_MISMATCH',
        `SKU "${documentId}" must belong to category "${recognizedEntry.category}".`
      );
    }
    if (!recognizedEntry.seededByDefault && !trimmedDescription) {
      throw new MenuCreateValidationError(
        'MISSING_AUTHORITATIVE_METADATA',
        `Authoritative description is required when creating "${documentId}".`
      );
    }
  }

  const numericPrice =
    typeof input.price === 'number'
      ? input.price
      : typeof input.price === 'string' && input.price.trim() !== ''
      ? Number(input.price)
      : NaN;

  if (
    !Number.isFinite(numericPrice) ||
    numericPrice < 0 ||
    numericPrice > VALIDATION_LIMITS.menuItem.priceMax
  ) {
    throw new MenuCreateValidationError(
      'INVALID_PRICE',
      `Authoritative price must be a finite number between 0 and ${VALIDATION_LIMITS.menuItem.priceMax} SAR.`
    );
  }

  let parsedStockQuantity: number | undefined;
  if (input.stockQuantity !== undefined && input.stockQuantity !== '') {
    const rawStock =
      typeof input.stockQuantity === 'number'
        ? input.stockQuantity
        : typeof input.stockQuantity === 'string'
        ? Number(input.stockQuantity.trim())
        : NaN;
    if (
      typeof rawStock !== 'number' ||
      !Number.isFinite(rawStock) ||
      !Number.isInteger(rawStock) ||
      rawStock < 0 ||
      rawStock > VALIDATION_LIMITS.menuItem.stockQuantityMax
    ) {
      throw new MenuCreateValidationError(
        'INVALID_STOCK',
        `Stock quantity must be a whole non-negative integer (0–${VALIDATION_LIMITS.menuItem.stockQuantityMax}).`
      );
    }
    parsedStockQuantity = rawStock;
  }

  if (typeof input.inStock !== 'boolean') {
    throw new MenuCreateValidationError(
      'INVALID_STOCK',
      'inStock must be a boolean.'
    );
  }

  if (parsedStockQuantity === 0 && input.inStock === true) {
    throw new MenuCreateValidationError(
      'INVALID_STOCK',
      'Items with stockQuantity = 0 must be marked out of stock (inStock = false).'
    );
  }

  const payload: Record<string, unknown> = {
    name: trimmedName,
    ...(trimmedNameAr ? { nameAr: trimmedNameAr } : {}),
    category: trimmedCategory,
    price: Number(numericPrice.toFixed(2)),
    description: trimmedDescription,
    ...(trimmedDescriptionAr ? { descriptionAr: trimmedDescriptionAr } : {}),
    inStock: input.inStock,
    ...(parsedStockQuantity !== undefined ? { stockQuantity: parsedStockQuantity } : {}),
    imageUrl: trimmedImageUrl,
    storagePath: trimmedStoragePath,
    ...(typeof input.allowMilkOption === 'boolean'
      ? { allowMilkOption: input.allowMilkOption }
      : {}),
    ...(typeof input.coconutMilkPrice === 'number' && Number.isFinite(input.coconutMilkPrice)
      ? { coconutMilkPrice: Number(input.coconutMilkPrice.toFixed(2)) }
      : {}),
    ...(typeof input.allowTemperature === 'boolean'
      ? { allowTemperature: input.allowTemperature }
      : {}),
  };

  return { documentId, payload };
}

export const DEFAULT_CATEGORIES: DefaultCategorySeed[] = [
  {
    id: 'cat-v60',
    key: 'V60',
    nameEn: 'V60',
    nameAr: 'قهوة V60',
    sortOrder: 0,
    allowMilkOption: true,
    allowTemperature: true,
  },
  {
    id: 'cat-espresso',
    key: 'Espresso',
    nameEn: 'Espresso',
    nameAr: 'إسبريسو',
    sortOrder: 1,
    allowMilkOption: true,
    allowTemperature: true,
  },
  {
    id: 'cat-matcha',
    key: 'Matcha',
    nameEn: 'Matcha',
    nameAr: 'ماتشا',
    sortOrder: 2,
    allowMilkOption: true,
    allowTemperature: true,
  },
  {
    id: 'cat-specialty',
    key: 'Specialty',
    nameEn: 'Specialty',
    nameAr: 'مشروبات خاصة',
    sortOrder: 3,
    allowMilkOption: true,
    allowTemperature: true,
  },
  {
    id: 'cat-coffee-of-the-day',
    key: COFFEE_OF_THE_DAY_CATEGORY,
    nameEn: COFFEE_OF_THE_DAY_CATEGORY,
    nameAr: 'قهوة اليوم',
    sortOrder: 4,
    allowMilkOption: false,
    allowTemperature: false,
  },
  {
    id: 'cat-cold-drinks',
    key: 'Cold Drinks',
    nameEn: 'Cold Drinks',
    nameAr: 'مشروبات باردة',
    sortOrder: 5,
    allowMilkOption: false,
    allowTemperature: false,
  },
  {
    id: 'cat-food',
    key: 'Food',
    nameEn: 'Food',
    nameAr: 'المخبوزات والحلويات',
    sortOrder: 6,
    allowMilkOption: false,
    allowTemperature: false,
  },
];
