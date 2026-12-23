import fs from 'node:fs';
import path from 'node:path';
import { CATEGORIES, MENU_ITEMS } from '../src/data/menu';
import {
  DEFAULT_COFFEE_OPTIONS,
  auditCartItemAgainstLiveCatalog,
  evaluateCheckoutVerificationState,
  resolveItemSupportsTemperature,
} from '../src/lib/customization';
import {
  FALLBACK_MENU_ITEMS,
  buildStarterMenuSafeMergePatch,
  buildStarterMenuSeedDoc,
  createMenuSnapshotHandlers,
  evaluateMenuDocStock,
  isMenuItemInStock,
  mapMenuDocToMenuItem,
  mapMenuSnapshotDocsToItems,
  planPalmMetricMenuSeed,
  resolveSeedCategoryInfo,
  seedPalmMetricMenuForAdmin,
  type MenuSeedStoreAdapter,
  type MenuSeedWriteOperation,
} from '../src/lib/firestoreSync';
import { filterAndSortMenuItems, INITIAL_MENU_FILTERS } from '../src/lib/menuFilter';
import {
  computeStockDeductionPlans,
  extractManagedNumericStock,
  isAuthoritativeMenuItemAvailable,
} from '../src/lib/authoritativePricing';
import type { CartItem, MenuItem } from '../src/types';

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

function createInMemorySeedAdapter(
  initialDocs: Record<string, Record<string, unknown>> = {},
) {
  const store = new Map<string, Record<string, unknown>>(
    Object.entries(initialDocs).map(([id, data]) => [id, { ...data }]),
  );
  const batches: MenuSeedWriteOperation[][] = [];
  let writeCounter = 0;

  const adapter: MenuSeedStoreAdapter = {
    async getMenuDocs(itemIds: string[]) {
      const result = new Map<string, Record<string, unknown> | null>();
      for (const id of itemIds) {
        const doc = store.get(id);
        result.set(id, doc ? { ...doc } : null);
      }
      return result;
    },
    async applyOperations(operations: MenuSeedWriteOperation[]) {
      batches.push(operations);
      for (const op of operations) {
        if (op.mode === 'merge') {
          const prev = store.get(op.itemId) ?? {};
          store.set(op.itemId, { ...prev, ...op.payload });
        } else {
          store.set(op.itemId, { ...op.payload });
        }
      }
    },
    serverTimestamp() {
      writeCounter += 1;
      return `SERVER_TS_${writeCounter}`;
    },
  };

  return { store, batches, adapter };
}

async function main() {
  await runTest(
    '1. COTD starter definitions preserve IDs, prices (6/8 SAR), AR/EN labels, supportsTemp, and canonical category',
    () => {
      const cotdCategory = CATEGORIES.find((c) => c.id === 'coffee-of-the-day');
      assert(cotdCategory, 'CATEGORIES must define coffee-of-the-day');
      assertEqual(cotdCategory!.en, 'Coffee of the Day', 'COTD EN category mismatch');
      assertEqual(cotdCategory!.ar, 'قهوة اليوم', 'COTD AR category mismatch');

      const cotdSmall = MENU_ITEMS.find((i) => i.id === 'cotd-small');
      const cotdLarge = MENU_ITEMS.find((i) => i.id === 'cotd-large');
      assert(cotdSmall && cotdLarge, 'cotd-small and cotd-large must exist in MENU_ITEMS');

      assertEqual(cotdSmall!.categoryId, 'coffee-of-the-day', 'cotd-small categoryId');
      assertEqual(cotdSmall!.price, 6, 'cotd-small price must remain 6 SAR');
      assertEqual(cotdSmall!.nameAr, 'قهوة اليوم – صغير', 'cotd-small AR label');
      assertEqual(cotdSmall!.nameEn, 'Coffee of the Day – Small', 'cotd-small EN label');
      assertEqual(cotdSmall!.supportsTemp, true, 'cotd-small supportsTemp');

      assertEqual(cotdLarge!.categoryId, 'coffee-of-the-day', 'cotd-large categoryId');
      assertEqual(cotdLarge!.price, 8, 'cotd-large price must remain 8 SAR');
      assertEqual(cotdLarge!.nameAr, 'قهوة اليوم – كبير', 'cotd-large AR label');
      assertEqual(cotdLarge!.nameEn, 'Coffee of the Day – Large', 'cotd-large EN label');
      assertEqual(cotdLarge!.supportsTemp, true, 'cotd-large supportsTemp');

      // Fallback catalog must also preserve canonical COTD metadata without inventing stock
      const fallbackSmall = FALLBACK_MENU_ITEMS.find((i) => i.id === 'cotd-small');
      const fallbackLarge = FALLBACK_MENU_ITEMS.find((i) => i.id === 'cotd-large');
      assert(fallbackSmall && fallbackLarge, 'Fallback COTD items must exist');
      assertEqual(fallbackSmall!.category, 'Coffee of the Day', 'Fallback COTD EN category');
      assertEqual(fallbackSmall!.categoryAr, 'قهوة اليوم', 'Fallback COTD AR category');
      assertEqual(fallbackSmall!.stockQuantity, undefined, 'Fallback must not invent stock');
      assertEqual(fallbackLarge!.category, 'Coffee of the Day', 'Fallback COTD large EN category');
    },
  );

  await runTest(
    '2. seedPalmMetricMenuForAdmin assigns COTD items to Coffee of the Day (never Specialty) and preserves unrelated categories',
    async () => {
      const cotdInfo = resolveSeedCategoryInfo('coffee-of-the-day');
      assertEqual(cotdInfo.category, 'Coffee of the Day', 'Seed category EN');
      assertEqual(cotdInfo.categoryId, 'coffee-of-the-day', 'Seed categoryId');
      assertEqual(cotdInfo.categoryAr, 'قهوة اليوم', 'Seed categoryAr');

      const { store, batches, adapter } = createInMemorySeedAdapter();
      await seedPalmMetricMenuForAdmin(adapter);

      assertEqual(batches.length, 1, 'Initial seed should perform 1 batch');
      assertEqual(batches[0].length, MENU_ITEMS.length, 'Initial seed should write all starter items');

      const seededSmall = store.get('cotd-small');
      const seededLarge = store.get('cotd-large');
      assert(seededSmall && seededLarge, 'COTD items should be seeded');

      assertEqual(seededSmall!.category, 'Coffee of the Day', 'cotd-small category must NOT fall back to Specialty');
      assertEqual(seededSmall!.categoryId, 'coffee-of-the-day', 'cotd-small categoryId');
      assertEqual(seededSmall!.categoryAr, 'قهوة اليوم', 'cotd-small categoryAr');
      assertEqual(seededSmall!.price, 6, 'cotd-small seeded price');
      assertEqual(seededSmall!.supportsTemp, true, 'cotd-small seeded supportsTemp');
      assertEqual('stockQuantity' in seededSmall!, false, 'Seed must not invent stockQuantity');
      assertEqual('stockCount' in seededSmall!, false, 'Seed must not invent stockCount');
      assertEqual('origin' in seededSmall!, false, 'Seed must not invent origin for COTD');
      assertEqual(seededSmall!.description, '', 'Seed must not invent description for COTD');

      assertEqual(seededLarge!.category, 'Coffee of the Day', 'cotd-large category');
      assertEqual(seededLarge!.categoryId, 'coffee-of-the-day', 'cotd-large categoryId');
      assertEqual(seededLarge!.categoryAr, 'قهوة اليوم', 'cotd-large categoryAr');
      assertEqual(seededLarge!.price, 8, 'cotd-large seeded price');
      assertEqual(seededLarge!.supportsTemp, true, 'cotd-large seeded supportsTemp');

      // Unrelated categories remain intact
      assertEqual(store.get('v60-ethiopia-hot-cold')?.category, 'V60', 'V60 category intact');
      assertEqual(store.get('espresso-flat-white')?.category, 'Espresso', 'Espresso category intact');
      assertEqual(store.get('matcha-iced')?.category, 'Matcha', 'Matcha category intact');
      assertEqual(
        store.get('specialty-iced-spanish-latte')?.category,
        'Specialty',
        'Specialty category intact',
      );
      assertEqual(store.get('cold-iced-tea-peach')?.category, 'Cold Drinks', 'Cold Drinks category intact');
      assertEqual(store.get('food-croissant')?.category, 'Food', 'Food category intact');
    },
  );

  await runTest(
    '3. Repeated seedPalmMetricMenuForAdmin calls are non-destructive and strictly idempotent',
    async () => {
      const { store, batches, adapter } = createInMemorySeedAdapter({
        'cotd-small': {
          name: 'Admin Custom Small COTD',
          nameEn: 'Coffee of the Day – Small',
          nameAr: 'قهوة اليوم – صغير',
          category: 'Coffee of the Day',
          categoryId: 'coffee-of-the-day',
          categoryAr: 'قهوة اليوم',
          price: 7.5,
          description: 'Single origin roast today',
          inStock: false,
          stockQuantity: 12,
          imageUrl: 'https://cdn.example.com/cotd.jpg',
          storagePath: 'menu/cotd.jpg',
          supportsTemp: true,
          order: 0,
          createdAt: 'ORIG_TS',
        },
        'cotd-large': {
          // Legacy minimal doc missing Arabic/metadata fields
          name: 'Coffee of the Day – Large',
          category: 'Coffee of the Day',
          price: 9,
          inStock: true,
          stockCount: 5,
          imageUrl: 'https://cdn.example.com/cotd-lg.jpg',
          createdAt: 'ORIG_TS_2',
        },
      });

      await seedPalmMetricMenuForAdmin(adapter);
      assertEqual(batches.length, 1, 'First pass applies missing items + safe merge patch');

      // Existing Admin-managed values on cotd-small must remain completely untouched
      const smallAfterFirst = store.get('cotd-small')!;
      assertEqual(smallAfterFirst.name, 'Admin Custom Small COTD', 'Admin name preserved');
      assertEqual(smallAfterFirst.price, 7.5, 'Admin price preserved');
      assertEqual(smallAfterFirst.inStock, false, 'Admin inStock preserved');
      assertEqual(smallAfterFirst.stockQuantity, 12, 'Admin stockQuantity preserved');
      assertEqual(smallAfterFirst.description, 'Single origin roast today', 'Admin description preserved');
      assertEqual(smallAfterFirst.imageUrl, 'https://cdn.example.com/cotd.jpg', 'Admin imageUrl preserved');
      assertEqual(smallAfterFirst.createdAt, 'ORIG_TS', 'createdAt preserved');

      // cotd-large preserves Admin price/stockCount/imageUrl/createdAt while safely backfilling missing identity metadata
      const largeAfterFirst = store.get('cotd-large')!;
      assertEqual(largeAfterFirst.price, 9, 'Admin price preserved on merge backfill');
      assertEqual(largeAfterFirst.stockCount, 5, 'Admin stockCount preserved on merge backfill');
      assertEqual(largeAfterFirst.imageUrl, 'https://cdn.example.com/cotd-lg.jpg', 'Admin imageUrl preserved');
      assertEqual(largeAfterFirst.createdAt, 'ORIG_TS_2', 'createdAt preserved on merge');
      assertEqual(largeAfterFirst.nameAr, 'قهوة اليوم – كبير', 'Missing nameAr backfilled');
      assertEqual(largeAfterFirst.categoryId, 'coffee-of-the-day', 'Missing categoryId backfilled');
      assertEqual(largeAfterFirst.categoryAr, 'قهوة اليوم', 'Missing categoryAr backfilled');
      assertEqual(largeAfterFirst.supportsTemp, true, 'Missing supportsTemp backfilled');

      // Second run must perform ZERO writes (idempotent)
      await seedPalmMetricMenuForAdmin(adapter);
      assertEqual(batches.length, 1, 'Second seed run must emit zero write batches when complete');

      const directSeedPlan = planPalmMetricMenuSeed(
        new Map(Array.from(store.entries()).map(([k, v]) => [k, v])),
        'TS_NOOP',
      );
      assertEqual(directSeedPlan.length, 0, 'planPalmMetricMenuSeed must return 0 operations on seeded catalog');

      // Smoke check exported pure helpers match contract
      const directSmallSeed = buildStarterMenuSeedDoc(MENU_ITEMS[0], 0, 'TS_DIRECT');
      assertEqual(directSmallSeed.category, 'Coffee of the Day', 'Direct seed builder COTD category');
      const noPatch = buildStarterMenuSafeMergePatch(MENU_ITEMS[0], 0, smallAfterFirst, 'TS_PATCH');
      assertEqual(noPatch, null, 'Safe merge returns null when starter metadata already exists');
    },
  );

  await runTest(
    '4. Customer stock sync maps positive stockQuantity, stockCount, and stricter Math.min across both (matching Admin contract)',
    async () => {
      // Positive stockQuantity
      const sqOnly = mapMenuDocToMenuItem(
        'cotd-small',
        { name: 'Coffee of the Day – Small', category: 'Coffee of the Day', price: 6, inStock: true, stockQuantity: 9 },
        '',
      );
      assertEqual(sqOnly.inStock, true, 'stockQuantity=9 -> inStock=true');
      assertEqual(sqOnly.stockQuantity, 9, 'stockQuantity=9 mapped cleanly');
      assertEqual(sqOnly.supportsTemp, true, 'COTD mapped item supports temperature');
      assertEqual(
        resolveItemSupportsTemperature(sqOnly, [], DEFAULT_COFFEE_OPTIONS),
        true,
        'COTD temperature toggle enabled',
      );

      // Positive stockCount only (canonicalized to MenuItem.stockQuantity)
      const scOnly = mapMenuDocToMenuItem(
        'food-croissant',
        { name: 'Butter Croissant', category: 'Food', price: 11, inStock: true, stockCount: 4 },
        '',
      );
      assertEqual(scOnly.inStock, true, 'stockCount=4 -> inStock=true');
      assertEqual(scOnly.stockQuantity, 4, 'stockCount=4 canonicalized into stockQuantity');
      assertEqual(scOnly.stockCount, 4, 'stockCount=4 preserved');

      // Both present and matching -> valid managed stock
      const matchingBoth = { id: 'espresso-flat-white', name: 'Flat White', category: 'Espresso', price: 11, inStock: true, stockQuantity: 3, stockCount: 3 };
      const adminManaged = extractManagedNumericStock(matchingBoth);
      const mappedBoth = mapMenuDocToMenuItem('espresso-flat-white', matchingBoth, '');
      assertEqual(mappedBoth.stockQuantity, adminManaged.availableQuantity, 'Customer canonical stock matches Admin when aligned');
      assertEqual(mappedBoth.stockQuantity, 3, 'Matching stockQuantity=3 & stockCount=3 yields 3');
      assertEqual(mappedBoth.inStock, true, 'positive aligned stock -> inStock=true');

      // Conflicting stockQuantity and stockCount -> fails closed
      const conflictingBoth = { name: 'Flat White', category: 'Espresso', price: 11, inStock: true, stockQuantity: 10, stockCount: 3 };
      const mappedConflict = mapMenuDocToMenuItem('espresso-flat-white', conflictingBoth, '');
      assertEqual(mappedConflict.inStock, false, 'Conflicting stockQuantity vs stockCount fails closed');
      assertEqual(mappedConflict.stockQuantity, undefined, 'Conflicting stock does not pick arbitrary value');

      // Map snapshot preserves COTD filtering & sort
      const items = await mapMenuSnapshotDocsToItems(
        [
          { id: 'cotd-small', data: { name: 'Coffee of the Day – Small', category: 'coffee-of-the-day', price: 6, inStock: true, stockQuantity: 5 } },
          { id: 'espresso-flat-white', data: matchingBoth },
        ],
        async (p) => p,
      );
      const cotdFiltered = filterAndSortMenuItems(
        items,
        { ...INITIAL_MENU_FILTERS, category: 'Coffee of the Day' },
        'en',
      );
      assertEqual(cotdFiltered.length, 1, 'COTD category filter matches normalized coffee-of-the-day category');
      assertEqual(cotdFiltered[0].id, 'cotd-small', 'Filtered item is cotd-small');
    },
  );

  await runTest(
    '5. Missing stock preserves inStock boolean and does NOT invent numeric stockQuantity = 0',
    () => {
      const legacyAvailable = mapMenuDocToMenuItem(
        'cotd-large',
        { name: 'Coffee of the Day – Large', category: 'Coffee of the Day', price: 8, inStock: true },
        '',
      );
      assertEqual(legacyAvailable.inStock, true, 'Missing numeric stock with inStock=true stays available');
      assertEqual(legacyAvailable.stockQuantity, undefined, 'Missing stockQuantity stays undefined, never 0');
      assertEqual(legacyAvailable.stockCount, undefined, 'Missing stockCount stays undefined');

      const nullStockUnavailable = mapMenuDocToMenuItem(
        'v60-ethiopia-hot-cold',
        { name: 'Ethiopia Hot / Cold', category: 'V60', price: 12, inStock: true, stockQuantity: null, stockCount: null },
        '',
      );
      assertEqual(nullStockUnavailable.inStock, false, 'Explicit null stock fields fail closed');
      assertEqual(nullStockUnavailable.stockQuantity, undefined, 'null stockQuantity stays undefined');

      const legacyUnavailable = mapMenuDocToMenuItem(
        'cotd-large',
        { name: 'Coffee of the Day – Large', category: 'Coffee of the Day', price: 8, inStock: false },
        '',
      );
      assertEqual(legacyUnavailable.inStock, false, 'Missing numeric stock with inStock=false is unavailable');
      assertEqual(legacyUnavailable.stockQuantity, undefined, 'Missing stock stays undefined when inStock=false');
    },
  );

  await runTest(
    '6. Zero stock, outOfStock, boolean false, stockStatus, and invalid numeric stock all fail closed (never purchasable)',
    () => {
      const cases: Array<{ label: string; data: Record<string, unknown>; expectedQty?: number }> = [
        { label: 'stockQuantity=0 with stale inStock=true', data: { name: 'A', price: 6, inStock: true, stockQuantity: 0 }, expectedQty: 0 },
        { label: 'stockCount=0 with stale inStock=true', data: { name: 'B', price: 6, inStock: true, stockCount: 0 }, expectedQty: 0 },
        { label: 'stockQuantity=5 but stockCount=0', data: { name: 'C', price: 6, inStock: true, stockQuantity: 5, stockCount: 0 }, expectedQty: undefined },
        { label: 'outOfStock=true despite positive stockQuantity', data: { name: 'D', price: 6, inStock: true, outOfStock: true, stockQuantity: 5 }, expectedQty: 5 },
        { label: 'inStock=false despite positive stockQuantity', data: { name: 'E', price: 6, inStock: false, stockQuantity: 5 }, expectedQty: 5 },
        { label: 'isAvailable=false despite inStock=true', data: { name: 'F', price: 6, inStock: true, isAvailable: false, stockQuantity: 5 }, expectedQty: 5 },
        { label: 'available=false despite inStock=true', data: { name: 'G', price: 6, inStock: true, available: false, stockQuantity: 5 }, expectedQty: 5 },
        { label: 'stockStatus=out_of_stock', data: { name: 'H', price: 6, inStock: true, stockStatus: 'out_of_stock', stockQuantity: 5 }, expectedQty: 5 },
        { label: 'negative stockQuantity=-2', data: { name: 'I', price: 6, inStock: true, stockQuantity: -2 }, expectedQty: undefined },
        { label: 'NaN stockQuantity', data: { name: 'J', price: 6, inStock: true, stockQuantity: Number.NaN }, expectedQty: undefined },
        { label: 'Infinity stockQuantity', data: { name: 'K', price: 6, inStock: true, stockQuantity: Number.POSITIVE_INFINITY }, expectedQty: undefined },
        { label: 'fractional stockQuantity=1.5', data: { name: 'L', price: 6, inStock: true, stockQuantity: 1.5 }, expectedQty: undefined },
        { label: 'string stockQuantity="5"', data: { name: 'M', price: 6, inStock: true, stockQuantity: '5' }, expectedQty: undefined },
        { label: 'valid stockQuantity=5 but invalid stockCount=-1', data: { name: 'N', price: 6, inStock: true, stockQuantity: 5, stockCount: -1 }, expectedQty: undefined },
      ];

      for (const testCase of cases) {
        assertEqual(isMenuItemInStock(testCase.data), false, `isMenuItemInStock must fail closed for ${testCase.label}`);
        const mapped = mapMenuDocToMenuItem('test-item', testCase.data, '');
        assertEqual(mapped.inStock, false, `mapped.inStock must be false for ${testCase.label}`);
        assertEqual(mapped.stockQuantity, testCase.expectedQty, `mapped.stockQuantity check for ${testCase.label}`);

        if (!('stockStatus' in testCase.data) && typeof testCase.data.stockQuantity !== 'string') {
          const adminAvail = isAuthoritativeMenuItemAvailable({ id: 'test-item', ...testCase.data }, 1);
          assertEqual(adminAvail.available, false, `Admin engine agrees unavailable for ${testCase.label}`);
        }
      }

      // Confirm sold-out mapped item blocks cart verification / checkout
      const soldOutItem = mapMenuDocToMenuItem(
        'cotd-small',
        { name: 'Coffee of the Day – Small', category: 'Coffee of the Day', price: 6, inStock: true, stockQuantity: 0 },
        '',
      );
      const cartItem: CartItem = {
        cartKey: 'cotd-small::hot::',
        itemId: 'cotd-small',
        name: 'Coffee of the Day – Small',
        nameEn: 'Coffee of the Day – Small',
        nameAr: 'قهوة اليوم – صغير',
        price: 6,
        basePrice: 6,
        customizationTotal: 0,
        quantity: 1,
        note: '',
        imageUrl: '',
        temp: 'hot',
      };
      const audit = auditCartItemAgainstLiveCatalog(
        cartItem,
        soldOutItem,
        null,
        true,
        DEFAULT_COFFEE_OPTIONS,
        'none',
      );
      assertEqual(audit.status, 'review_required', 'Sold-out item must force review_required in cart');
      assert(
        audit.reasons.some((r) => r.code === 'item_unavailable'),
        'Sold-out item must include item_unavailable reason',
      );

      const checkoutState = evaluateCheckoutVerificationState(
        [cartItem],
        new Map([[soldOutItem.id, soldOutItem]]),
        { [soldOutItem.id]: { config: null, status: 'none' } },
        DEFAULT_COFFEE_OPTIONS,
      );
      assertEqual(checkoutState.hasBlockingReview, true, 'Checkout must block sold-out item');
      assertEqual(
        checkoutState.blockedReasonKey,
        'cartReviewSubmitBlocked',
        'Checkout blocked reason key for sold-out item',
      );
    },
  );

  await runTest(
    '7. subscribeMenu snapshot & offline error handlers preserve FALLBACK_MENU_ITEMS while delivering live zero-stock overrides cleanly',
    async () => {
      const emissions: MenuItem[][] = [];
      const handlers = createMenuSnapshotHandlers((items) => {
        emissions.push(items);
      }, async (p) => p);

      // Empty Firestore snapshot falls back to FALLBACK_MENU_ITEMS
      await handlers.onSnapshotData([], true);
      assertEqual(emissions.length, 1, 'Empty snapshot emits fallback');
      assertEqual(emissions[0].length, FALLBACK_MENU_ITEMS.length, 'Empty snapshot matches fallback catalog size');

      // Firestore error falls back to FALLBACK_MENU_ITEMS
      handlers.onSnapshotError(new Error('offline'));
      assertEqual(emissions.length, 2, 'Error falls back to FALLBACK_MENU_ITEMS');
      assertEqual(emissions[1][0].id, FALLBACK_MENU_ITEMS[0].id, 'Error emission uses fallback items');

      // Non-empty snapshot with a zero-stock item keeps that item inStock=false instead of reviving via fallback
      await handlers.onSnapshotData(
        [{ id: 'cotd-small', data: { name: 'Coffee of the Day – Small', category: 'Coffee of the Day', price: 6, inStock: true, stockQuantity: 0 } }],
        false,
      );
      assertEqual(emissions.length, 3, 'Live snapshot emits resolved list');
      assertEqual(emissions[2].length, 1, 'Live non-empty snapshot does not revert to fallback');
      assertEqual(emissions[2][0].inStock, false, 'Live zero-stock item remains unpurchasable');
      assertEqual(emissions[2][0].stockQuantity, 0, 'Live zero-stock item preserves stockQuantity=0');
    },
  );

  await runTest(
    '8. Admin stock deduction contract alignment stays intact for positive stock and fails closed on 0',
    () => {
      const evalValid = evaluateMenuDocStock({ inStock: true, stockQuantity: 2 });
      assertEqual(evalValid.hasManagedStock, true, 'Managed stock detected');
      assertEqual(evalValid.canonicalStockQuantity, 2, 'Canonical quantity is 2');

      const plans = computeStockDeductionPlans(
        [{ itemId: 'cotd-small', name: 'Coffee of the Day – Small', quantity: 2 }],
        {
          getMenuDoc: () => ({
            id: 'cotd-small',
            name: 'Coffee of the Day – Small',
            category: 'Coffee of the Day',
            price: 6,
            inStock: true,
            stockQuantity: 2,
          }),
          getCustomizationDoc: () => null,
        },
      );
      assertEqual(plans.length, 1, 'Stock deduction plan generated');
      assertEqual(plans[0].remainingStock, 0, 'Remaining stock becomes 0');
    },
  );

  await runTest(
    '9. Source guardrails verify COTD category in seedAllowedCategories and preserved Stage 04O.7 boundaries',
    () => {
      const firestoreSyncSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/lib/firestoreSync.ts'),
        'utf8',
      );
      assert(
        firestoreSyncSrc.includes("'Coffee of the Day'") &&
          firestoreSyncSrc.includes('SEED_ALLOWED_CATEGORIES'),
        'firestoreSync must include Coffee of the Day in SEED_ALLOWED_CATEGORIES',
      );
      assert(
        firestoreSyncSrc.includes("where('inStock', '==', true)"),
        'subscribeMenu must preserve Spark Rules query filter where(inStock, ==, true)',
      );
    },
  );

  console.log(`\nStage 04O.8 Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main();
