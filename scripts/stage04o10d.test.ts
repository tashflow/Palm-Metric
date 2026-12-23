import fs from 'node:fs';
import path from 'node:path';
import { COPY } from '../src/data/i18n';
import {
  calculateAuthoritativeOrderRequestPricing,
  inspectOrderRequestVerification,
  isAuthoritativeMenuItemAvailable,
  validateAndPriceOrderRequestItem,
} from '../src/lib/authoritativePricing';
import { migrateLegacyCartItems, validateCartLimits } from '../src/lib/cart';
import {
  auditCartItemAgainstLiveCatalog,
  DEFAULT_COFFEE_OPTIONS,
  evaluateCheckoutVerificationState,
  getMaxAllowedQtyForItem,
  MAX_CART_LINE_ITEMS,
  MAX_ITEM_CUSTOMIZATIONS_CAP,
  MAX_ITEM_QUANTITY_CAP,
} from '../src/lib/customization';
import {
  buildCallableCreateOrderPayload,
  buildCanonicalOrderPayload,
  buildCustomerOrderRequestPayload,
  evaluateMenuDocStock,
  isMenuItemInStock,
  mapMenuDocToMenuItem,
  mapMenuSnapshotDocsToItems,
  mapOrderRequestSnapshot,
  MAX_ORDER_ITEM_QUANTITY,
  MAX_ORDER_REQUEST_ITEMS,
  MAX_STOCK_QUANTITY,
  OrderRequestError,
  submitCustomerOrderRequest,
} from '../src/lib/firestoreSync';
import type { CartItem, MenuItem, ProductCustomizationConfig } from '../src/types';

let passed = 0;
let failed = 0;

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(message);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected=${String(expected)}, actual=${String(actual)}`);
  }
}

async function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL: ${name} ->`, err instanceof Error ? err.message : err);
  }
}

function makeCartItem(overrides: Partial<CartItem> = {}): CartItem {
  return {
    cartKey: overrides.cartKey ?? 'espresso-flat-white::hot::',
    itemId: overrides.itemId ?? 'espresso-flat-white',
    name: overrides.name ?? 'Flat White',
    nameEn: overrides.nameEn ?? 'Flat White',
    nameAr: overrides.nameAr ?? 'فلات وايت',
    price: overrides.price ?? 15,
    basePrice: overrides.basePrice ?? 15,
    customizationTotal: overrides.customizationTotal ?? 0,
    customizations: overrides.customizations,
    imageUrl: '',
    quantity: overrides.quantity ?? 1,
    note: overrides.note ?? '',
    temp: overrides.temp,
  };
}

function makeMenuItem(overrides: Partial<MenuItem> = {}): MenuItem {
  return {
    id: overrides.id ?? 'espresso-flat-white',
    name: overrides.name ?? 'Flat White',
    nameEn: overrides.nameEn ?? 'Flat White',
    nameAr: overrides.nameAr ?? 'فلات وايت',
    description: '',
    price: overrides.price ?? 15,
    category: overrides.category ?? 'Espresso',
    imageUrl: '',
    inStock: overrides.inStock ?? true,
    stockQuantity: overrides.stockQuantity,
    stockCount: overrides.stockCount,
  };
}

async function main() {
  console.log('Running Stage 04O.10D-1 Customer Final Contract Alignment Regression Tests...\n');

  await runTest('1. Shared quantity and order bounds match paired Admin/Rules contract (max 50)', () => {
    assertEqual(MAX_ITEM_QUANTITY_CAP, 50, 'MAX_ITEM_QUANTITY_CAP is 50');
    assertEqual(MAX_ORDER_ITEM_QUANTITY, 50, 'MAX_ORDER_ITEM_QUANTITY is 50');
    assertEqual(MAX_CART_LINE_ITEMS, 5, 'MAX_CART_LINE_ITEMS is 5');
    assertEqual(MAX_ORDER_REQUEST_ITEMS, 5, 'MAX_ORDER_REQUEST_ITEMS is 5');
    assertEqual(MAX_ITEM_CUSTOMIZATIONS_CAP, 8, 'MAX_ITEM_CUSTOMIZATIONS_CAP is 8');
  });

  await runTest('2. Order request payload & submission accept quantity 50 and reject 51 and 99 fail-closed', async () => {
    const valid50 = buildCustomerOrderRequestPayload(
      {
        orderType: 'pickup',
        customerName: 'Nadia',
        customerPhone: '0551234567',
        items: [{ itemId: 'cotd-small', quantity: 50 }],
      },
      'uid_qty_50',
      'req_qty_50_valid',
    );
    assertEqual(valid50.items[0].quantity, 50, 'Quantity 50 passes request builder');

    for (const invalidQty of [51, 99, 0, -1, 1.5, Number.NaN]) {
      let builderErr: unknown = null;
      try {
        buildCustomerOrderRequestPayload(
          {
            orderType: 'pickup',
            customerName: 'Nadia',
            customerPhone: '0551234567',
            items: [{ itemId: 'cotd-small', quantity: invalidQty }],
          },
          'uid_qty_invalid',
          'req_qty_invalid_01',
        );
      } catch (err) {
        builderErr = err;
      }
      assert(
        builderErr instanceof OrderRequestError && builderErr.reasonCode === 'INVALID_QUANTITY',
        `Payload builder rejects quantity ${String(invalidQty)} with INVALID_QUANTITY`,
      );

      let writeCalled = false;
      let submitErr: unknown = null;
      try {
        await submitCustomerOrderRequest(
          {
            requestId: 'req_qty_submit_fail_01',
            orderType: 'pickup',
            customerName: 'Nadia',
            customerPhone: '0551234567',
            items: [{ itemId: 'cotd-small', quantity: invalidQty }],
          },
          {
            ensureSession: async () => ({ user: { uid: 'uid_qty_invalid' } }),
            getExistingRequest: async () => null,
            createRequestDoc: async () => {
              writeCalled = true;
            },
            serverTimestampValue: () => 'SERVER_TS',
          },
        );
      } catch (err) {
        submitErr = err;
      }
      assert(!writeCalled, `No Firestore write occurs for invalid qty ${String(invalidQty)}`);
      assert(
        submitErr instanceof OrderRequestError && submitErr.reasonCode === 'INVALID_QUANTITY',
        `submitCustomerOrderRequest rejects qty ${String(invalidQty)} fail-closed`,
      );
    }

    // Authoritative pricing validator agrees: 50 accepted, 51 & 99 rejected
    const menuRecord = {
      id: 'cotd-small',
      name: 'Coffee of the Day – Small',
      price: 6,
      inStock: true,
    };
    const priced50 = validateAndPriceOrderRequestItem(
      { itemId: 'cotd-small', quantity: 50 },
      menuRecord,
      null,
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(priced50.lineTotalHalalas, 30000, 'Authoritative pricing accepts qty=50 (300.00 SAR)');

    for (const badQty of [51, 99]) {
      let pricingErr: unknown = null;
      try {
        validateAndPriceOrderRequestItem(
          { itemId: 'cotd-small', quantity: badQty },
          menuRecord,
          null,
          DEFAULT_COFFEE_OPTIONS,
        );
      } catch (err) {
        pricingErr = err;
      }
      assert(
        pricingErr !== null &&
          typeof pricingErr === 'object' &&
          'reasonCode' in pricingErr &&
          (pricingErr as { reasonCode?: string }).reasonCode === 'INVALID_QUANTITY',
        `Authoritative pricing rejects qty ${badQty} with INVALID_QUANTITY`,
      );
    }
  });

  await runTest('3. Helper mappers & legacy cart migration reject or preserve invalid quantities without clamping to 50', () => {
    for (const validQty of [1, 50]) {
      const canonicalValid = buildCanonicalOrderPayload(
        {
          orderType: 'pickup',
          customerName: 'Sami',
          customerPhone: '0551234567',
          items: [
            {
              itemId: 'espresso-latte',
              name: 'Latte',
              price: 14,
              quantity: validQty,
              note: '',
              imageUrl: '',
            },
          ],
          total: 14 * validQty,
        },
        'uid_sami_1',
        'PM-100001',
      );
      assertEqual(canonicalValid.items[0].quantity, validQty, `buildCanonicalOrderPayload accepts qty ${validQty}`);

      const callableValid = buildCallableCreateOrderPayload({
        idempotencyKey: 'idem_test_12345',
        orderType: 'pickup',
        customerName: 'Sami',
        customerPhone: '0551234567',
        items: [
          {
            itemId: 'espresso-latte',
            name: 'Latte',
            price: 14,
            quantity: validQty,
            note: '',
            imageUrl: '',
          },
        ],
        total: 14 * validQty,
      });
      assertEqual(callableValid.items[0].quantity, validQty, `buildCallableCreateOrderPayload accepts qty ${validQty}`);
    }

    for (const invalidQty of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 51, 99]) {
      let canonicalErr: unknown = null;
      try {
        buildCanonicalOrderPayload(
          {
            orderType: 'pickup',
            customerName: 'Sami',
            customerPhone: '0551234567',
            items: [
              {
                itemId: 'espresso-latte',
                name: 'Latte',
                price: 14,
                quantity: invalidQty,
                note: '',
                imageUrl: '',
              },
            ],
            total: 14,
          },
          'uid_sami_1',
          'PM-100001',
        );
      } catch (err) {
        canonicalErr = err;
      }
      assert(
        canonicalErr instanceof OrderRequestError && canonicalErr.reasonCode === 'INVALID_QUANTITY',
        `buildCanonicalOrderPayload rejects invalid qty ${String(invalidQty)} with INVALID_QUANTITY`,
      );

      let callableErr: unknown = null;
      try {
        buildCallableCreateOrderPayload({
          idempotencyKey: 'idem_test_12345',
          orderType: 'pickup',
          customerName: 'Sami',
          customerPhone: '0551234567',
          items: [
            {
              itemId: 'espresso-latte',
              name: 'Latte',
              price: 14,
              quantity: invalidQty,
              note: '',
              imageUrl: '',
            },
          ],
          total: 14,
        });
      } catch (err) {
        callableErr = err;
      }
      assert(
        callableErr instanceof OrderRequestError && callableErr.reasonCode === 'INVALID_QUANTITY',
        `buildCallableCreateOrderPayload rejects invalid qty ${String(invalidQty)} with INVALID_QUANTITY`,
      );
    }

    const snapCatalog = {
      getMenuDoc: () => ({ id: 'cotd-small', name: 'Coffee of the Day – Small', price: 6, inStock: true }),
      getCustomizationDoc: () => null,
      coffeeOptions: DEFAULT_COFFEE_OPTIONS,
    };

    const validSnap = mapOrderRequestSnapshot('req_snap_valid', {
      requestId: 'req_snap_valid',
      customerUid: 'uid_sami_1',
      customerName: 'Sami',
      customerContact: '0551234567',
      items: [
        { itemId: 'cotd-small', quantity: 1 },
        { itemId: 'cotd-small', quantity: 50 },
      ],
      status: 'pending_review',
    });
    assertEqual(validSnap.items[0].quantity, 1, 'mapOrderRequestSnapshot preserves valid qty 1');
    assertEqual(validSnap.items[1].quantity, 50, 'mapOrderRequestSnapshot preserves valid qty 50');

    for (const malformedQty of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 51, 80, 99, undefined]) {
      const snapshotMapped = mapOrderRequestSnapshot('req_snap_invalid', {
        requestId: 'req_snap_invalid',
        customerUid: 'uid_sami_1',
        customerName: 'Sami',
        customerContact: '0551234567',
        orderType: 'pickup',
        currency: 'SAR',
        items: [{ itemId: 'cotd-small', quantity: malformedQty }],
        status: 'pending_review',
      });
      const mappedQty = snapshotMapped.items[0].quantity;
      if (typeof malformedQty === 'number' && !Number.isNaN(malformedQty)) {
        assertEqual(mappedQty, malformedQty, `mapOrderRequestSnapshot preserves raw qty ${String(malformedQty)}`);
      } else {
        assert(Number.isNaN(mappedQty), `mapOrderRequestSnapshot preserves NaN for ${String(malformedQty)} instead of defaulting to 1`);
      }

      const inspection = inspectOrderRequestVerification(snapshotMapped, snapCatalog);
      assert(
        !inspection.canApprove && inspection.issues.some((i) => i.code === 'INVALID_QUANTITY'),
        `Downstream inspection rejects mapped malformed qty ${String(malformedQty)} with INVALID_QUANTITY`,
      );

      let calcRejected = false;
      try {
        calculateAuthoritativeOrderRequestPricing(snapshotMapped, snapCatalog);
      } catch {
        calcRejected = true;
      }
      assert(calcRejected, `Downstream authoritative pricing throws for mapped malformed qty ${String(malformedQty)}`);
    }

    const migrated = migrateLegacyCartItems([
      makeCartItem({ cartKey: 'cotd-small::hot::', itemId: 'cotd-small', quantity: 35 }),
      makeCartItem({ cartKey: 'cotd-small::hot::', itemId: 'cotd-small', quantity: 40 }),
      makeCartItem({ cartKey: 'espresso-latte::hot::', itemId: 'espresso-latte', quantity: 99 }),
      makeCartItem({ cartKey: 'espresso-americano::hot::', itemId: 'espresso-americano', quantity: 51 }),
      makeCartItem({ cartKey: 'espresso-cortado::hot::', itemId: 'espresso-cortado', quantity: 1.5 }),
      makeCartItem({ cartKey: 'espresso-mocha::hot::', itemId: 'espresso-mocha', quantity: 0 }),
    ]);
    assertEqual(migrated.length, 5, 'migrateLegacyCartItems never drops invalid lines');
    assertEqual(migrated[0].quantity, 75, 'Merged duplicate legacy cart lines preserve 75 instead of clamping to 50');
    assertEqual(migrated[1].quantity, 99, 'Legacy qty 99 preserved without clamping to 50');
    assertEqual(migrated[2].quantity, 51, 'Legacy qty 51 preserved without clamping to 50');
    assertEqual(migrated[3].quantity, 1.5, 'Legacy qty 1.5 preserved without coercion');
    assertEqual(migrated[4].quantity, 0, 'Legacy qty 0 preserved without coercion');

    const issues = validateCartLimits(migrated);
    assert(
      issues.filter((i) => i.code === 'INVALID_QUANTITY').length === 5,
      'validateCartLimits flags all 5 invalid legacy quantities explicitly',
    );
  });

  await runTest('4. Quantity selector caps (getMaxAllowedQtyForItem) & split-line SKU checkout verification enforce 50 & stock', () => {
    assertEqual(
      getMaxAllowedQtyForItem(makeMenuItem({ id: 'unmanaged', inStock: true })),
      50,
      'Unmanaged item caps at 50',
    );
    assertEqual(
      getMaxAllowedQtyForItem(makeMenuItem({ id: 'high-stock', inStock: true, stockQuantity: 250 })),
      50,
      'High stock (> 50) caps at 50',
    );
    assertEqual(
      getMaxAllowedQtyForItem(makeMenuItem({ id: 'exact-50', inStock: true, stockQuantity: 50 })),
      50,
      'Exact stock=50 returns 50',
    );
    assertEqual(
      getMaxAllowedQtyForItem(makeMenuItem({ id: 'low-stock', inStock: true, stockQuantity: 12 })),
      12,
      'Lower stock=12 caps at 12',
    );
    assertEqual(
      getMaxAllowedQtyForItem(makeMenuItem({ id: 'zero-stock', inStock: false, stockQuantity: 0 })),
      0,
      'Out of stock returns 0',
    );

    const unmanagedMenu = makeMenuItem({ id: 'espresso-latte', price: 14, inStock: true });
    const configs: Record<string, { config: ProductCustomizationConfig | null; status: 'none' }> = {
      'espresso-latte': { config: null, status: 'none' },
    };

    // Exact 50 across split lines passes when unmanaged
    const split50Summary = evaluateCheckoutVerificationState(
      [
        makeCartItem({ cartKey: 'espresso-latte::hot::', itemId: 'espresso-latte', price: 14, quantity: 30 }),
        makeCartItem({ cartKey: 'espresso-latte::cold::', itemId: 'espresso-latte', price: 14, quantity: 20 }),
      ],
      new Map([[unmanagedMenu.id, unmanagedMenu]]),
      configs,
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(split50Summary.hasBlockingReview, false, 'Split lines totaling 50 pass checkout verification');
    assertEqual(split50Summary.blockedReasonKey, null, 'No blocking reason for split lines totaling 50');

    // Split lines totaling 51 fail closed with max_quantity_exceeded (maxQty: 50)
    const split51Summary = evaluateCheckoutVerificationState(
      [
        makeCartItem({ cartKey: 'espresso-latte::hot::', itemId: 'espresso-latte', price: 14, quantity: 30 }),
        makeCartItem({ cartKey: 'espresso-latte::cold::', itemId: 'espresso-latte', price: 14, quantity: 21 }),
      ],
      new Map([[unmanagedMenu.id, unmanagedMenu]]),
      configs,
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(split51Summary.hasBlockingReview, true, 'Split lines totaling 51 block checkout');
    assertEqual(split51Summary.blockedReasonKey, 'cartReviewSubmitBlocked', 'Split 51 sets cartReviewSubmitBlocked');
    const splitReason = split51Summary.auditMap
      .get('espresso-latte::hot::')
      ?.reasons.find((r) => r.code === 'max_quantity_exceeded');
    assert(
      splitReason && splitReason.code === 'max_quantity_exceeded' && splitReason.maxQty === 50,
      'max_quantity_exceeded reports maxQty=50',
    );

    // Direct tampered single line qty=51 and qty=99 blocked
    for (const tamperedQty of [51, 99]) {
      const directAudit = auditCartItemAgainstLiveCatalog(
        makeCartItem({ cartKey: 'espresso-latte::hot::', itemId: 'espresso-latte', price: 14, quantity: tamperedQty }),
        unmanagedMenu,
        null,
        true,
        DEFAULT_COFFEE_OPTIONS,
        'none',
        { catalogLoaded: true, totalSkuQuantity: tamperedQty },
      );
      assertEqual(directAudit.status, 'review_required', `Tampered qty=${tamperedQty} flagged review_required`);
      const maxReason = directAudit.reasons.find((r) => r.code === 'max_quantity_exceeded');
      assert(
        maxReason && maxReason.code === 'max_quantity_exceeded' && maxReason.maxQty === 50,
        `Tampered qty=${tamperedQty} reports maxQty=50`,
      );
    }

    // Split lines totaling 11 when stockQuantity=10 blocked by stock before 50
    const stockLimitedMenu = makeMenuItem({ id: 'espresso-latte', price: 14, inStock: true, stockQuantity: 10 });
    const stockSummary = evaluateCheckoutVerificationState(
      [
        makeCartItem({ cartKey: 'espresso-latte::hot::', itemId: 'espresso-latte', price: 14, quantity: 6 }),
        makeCartItem({ cartKey: 'espresso-latte::cold::', itemId: 'espresso-latte', price: 14, quantity: 5 }),
      ],
      new Map([[stockLimitedMenu.id, stockLimitedMenu]]),
      configs,
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(stockSummary.hasBlockingReview, true, 'Split lines totaling 11 > stock=10 block checkout');
    assert(
      stockSummary.auditMap
        .get('espresso-latte::hot::')
        ?.reasons.some((r) => r.code === 'insufficient_stock'),
      'Reports insufficient_stock when total > stockQuantity',
    );
  });

  await runTest('5. Omitted stock fields stay unmanaged, while explicit null stock fields fail closed', async () => {
    // A. Omitted fields
    const omittedEval = evaluateMenuDocStock({ inStock: true });
    assertEqual(omittedEval.hasManagedStock, false, 'Omitted stock hasManagedStock=false');
    assertEqual(omittedEval.hasInvalidStock, false, 'Omitted stock hasInvalidStock=false');
    assertEqual(omittedEval.isAvailable, true, 'Omitted stock with inStock=true stays available');
    assertEqual(omittedEval.canonicalStockQuantity, undefined, 'Omitted stock keeps canonicalStockQuantity=undefined');

    const omittedMapped = mapMenuDocToMenuItem(
      'cotd-small',
      { name: 'Coffee of the Day – Small', category: 'Coffee of the Day', price: 6, inStock: true },
      '',
    );
    assertEqual(omittedMapped.inStock, true, 'Mapped omitted stock stays inStock=true');
    assertEqual(omittedMapped.stockQuantity, undefined, 'Mapped omitted stock does not invent 0');
    assertEqual(omittedMapped.stockCount, undefined, 'Mapped omitted stockCount stays undefined');
    assertEqual(
      isAuthoritativeMenuItemAvailable({ id: 'cotd-small', price: 6, inStock: true }, 50).available,
      true,
      'Authoritative check treats omitted stock as unmanaged',
    );

    // Omitted but inStock=false -> unavailable without inventing stock=0
    const omittedOut = mapMenuDocToMenuItem(
      'cotd-large',
      { name: 'Coffee of the Day – Large', category: 'Coffee of the Day', price: 8, inStock: false },
      '',
    );
    assertEqual(omittedOut.inStock, false, 'Omitted stock with inStock=false is unavailable');
    assertEqual(omittedOut.stockQuantity, undefined, 'Does not invent stockQuantity=0');

    // Explicit undefined behaves like omitted
    const undefinedEval = evaluateMenuDocStock({ inStock: true, stockQuantity: undefined });
    assertEqual(undefinedEval.hasManagedStock, false, 'Undefined stockQuantity treated as omitted');
    assertEqual(undefinedEval.isAvailable, true, 'Undefined stockQuantity with inStock=true stays available');

    // B. Explicit null fields MUST fail closed
    const nullQtyEval = evaluateMenuDocStock({ inStock: true, stockQuantity: null });
    assertEqual(nullQtyEval.hasManagedStock, true, 'stockQuantity: null sets hasManagedStock=true');
    assertEqual(nullQtyEval.hasInvalidStock, true, 'stockQuantity: null sets hasInvalidStock=true');
    assertEqual(nullQtyEval.isAvailable, false, 'stockQuantity: null fails closed (isAvailable=false)');
    assertEqual(nullQtyEval.canonicalStockQuantity, undefined, 'stockQuantity: null leaves canonicalStockQuantity undefined');

    const nullCountEval = evaluateMenuDocStock({ inStock: true, stockCount: null });
    assertEqual(nullCountEval.hasManagedStock, true, 'stockCount: null sets hasManagedStock=true');
    assertEqual(nullCountEval.hasInvalidStock, true, 'stockCount: null sets hasInvalidStock=true');
    assertEqual(nullCountEval.isAvailable, false, 'stockCount: null fails closed (isAvailable=false)');
    assertEqual(nullCountEval.canonicalStockQuantity, undefined, 'stockCount: null leaves canonicalStockQuantity undefined');

    const bothNullEval = evaluateMenuDocStock({ inStock: true, stockQuantity: null, stockCount: null });
    assertEqual(bothNullEval.hasManagedStock, true, 'Both null sets hasManagedStock=true');
    assertEqual(bothNullEval.hasInvalidStock, true, 'Both null sets hasInvalidStock=true');
    assertEqual(bothNullEval.isAvailable, false, 'Both null fails closed');

    const mixedNullEvalA = evaluateMenuDocStock({ inStock: true, stockQuantity: 5, stockCount: null });
    assertEqual(mixedNullEvalA.isAvailable, false, 'stockQuantity=5 + stockCount=null fails closed');
    assertEqual(mixedNullEvalA.hasInvalidStock, true, 'stockQuantity=5 + stockCount=null flagged invalid');

    const mixedNullEvalB = evaluateMenuDocStock({ inStock: true, stockQuantity: null, stockCount: 5 });
    assertEqual(mixedNullEvalB.isAvailable, false, 'stockQuantity=null + stockCount=5 fails closed');
    assertEqual(mixedNullEvalB.hasInvalidStock, true, 'stockQuantity=null + stockCount=5 flagged invalid');

    for (const [label, data] of [
      ['stockQuantity: null', { name: 'Latte', category: 'Espresso', price: 14, inStock: true, stockQuantity: null }],
      ['stockCount: null', { name: 'Latte', category: 'Espresso', price: 14, inStock: true, stockCount: null }],
      ['both null', { name: 'Latte', category: 'Espresso', price: 14, inStock: true, stockQuantity: null, stockCount: null }],
      ['5 + null', { name: 'Latte', category: 'Espresso', price: 14, inStock: true, stockQuantity: 5, stockCount: null }],
    ] as const) {
      assertEqual(isMenuItemInStock(data), false, `isMenuItemInStock fails closed for ${label}`);
      const mapped = mapMenuDocToMenuItem('espresso-latte', data, '');
      assertEqual(mapped.inStock, false, `mapMenuDocToMenuItem fails closed for ${label}`);
      assertEqual(mapped.stockQuantity, undefined, `mapMenuDocToMenuItem omits stockQuantity for ${label}`);
      assertEqual(mapped.stockCount, undefined, `mapMenuDocToMenuItem omits stockCount for ${label}`);
      assertEqual(
        isAuthoritativeMenuItemAvailable({ id: 'espresso-latte', ...data }, 1).available,
        false,
        `Authoritative stock check fails closed for ${label}`,
      );
    }

    // Snapshot mapping & cart checkout block when explicit null stock arrives live
    const mappedDocs = await mapMenuSnapshotDocsToItems(
      [
        { id: 'cotd-small', data: { name: 'Coffee of the Day – Small', category: 'Coffee of the Day', price: 6, inStock: true } },
        { id: 'espresso-latte', data: { name: 'Latte', category: 'Espresso', price: 14, inStock: true, stockQuantity: null } },
      ],
      async (u) => u,
    );
    const cotdMapped = mappedDocs.find((d) => d.id === 'cotd-small')!;
    const latteMapped = mappedDocs.find((d) => d.id === 'espresso-latte')!;
    assertEqual(cotdMapped.inStock, true, 'Snapshot keeps omitted stock item available');
    assertEqual(latteMapped.inStock, false, 'Snapshot marks explicit null stock item unavailable');

    const checkoutSummary = evaluateCheckoutVerificationState(
      [makeCartItem({ cartKey: 'espresso-latte::hot::', itemId: 'espresso-latte', price: 14, quantity: 1 })],
      new Map(mappedDocs.map((m) => [m.id, m])),
      { 'espresso-latte': { config: null, status: 'none' } },
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(checkoutSummary.hasBlockingReview, true, 'Explicit null stock blocks checkout cleanly');
    assert(
      checkoutSummary.auditMap
        .get('espresso-latte::hot::')
        ?.reasons.some((r) => r.code === 'item_unavailable'),
      'Explicit null stock reports item_unavailable at checkout',
    );
  });

  await runTest('6. Edge stock cases (0, conflicting, out-of-range, non-boolean, bad stockStatus) remain fail-closed', () => {
    const zeroEval = evaluateMenuDocStock({ inStock: true, stockQuantity: 0 });
    assertEqual(zeroEval.isAvailable, false, 'stockQuantity=0 is unavailable');
    assertEqual(zeroEval.canonicalStockQuantity, 0, 'stockQuantity=0 keeps canonicalStockQuantity=0');
    assertEqual(zeroEval.hasInvalidStock, false, 'stockQuantity=0 is valid zero stock');

    const conflictEval = evaluateMenuDocStock({ inStock: true, stockQuantity: 10, stockCount: 3 });
    assertEqual(conflictEval.isAvailable, false, 'Conflicting dual stock fields fail closed');
    assertEqual(conflictEval.hasInvalidStock, true, 'Conflicting dual stock fields mark invalid');

    const overMaxEval = evaluateMenuDocStock({ inStock: true, stockQuantity: MAX_STOCK_QUANTITY + 1 });
    assertEqual(overMaxEval.isAvailable, false, 'Stock > 100000 fails closed');
    assertEqual(overMaxEval.hasInvalidStock, true, 'Stock > 100000 marks invalid');

    const badStatusEval = evaluateMenuDocStock({ inStock: true, stockStatus: 'unknown_status' });
    assertEqual(badStatusEval.isAvailable, false, 'Unrecognized stockStatus fails closed');
    assertEqual(badStatusEval.hasInvalidStock, true, 'Unrecognized stockStatus marks invalid');

    const badBoolEval = evaluateMenuDocStock({ inStock: 'true' });
    assertEqual(badBoolEval.isAvailable, false, 'Non-boolean inStock fails closed');
    assertEqual(badBoolEval.hasInvalidStock, true, 'Non-boolean inStock marks invalid');
  });

  await runTest('7. Bilingual copy and source files enforce 50 cap without leftover 99 item-quantity caps', () => {
    assert(COPY.en.errInvalidQuantity.includes('1 and 50'), 'EN quantity error references 1 and 50');
    assert(!COPY.en.errInvalidQuantity.includes('99'), 'EN quantity error does not reference 99');
    assert(COPY.ar.errInvalidQuantity.includes('١ و ٥٠'), 'AR quantity error references ١ و ٥٠');
    assert(!COPY.ar.errInvalidQuantity.includes('٩٩'), 'AR quantity error does not reference ٩٩');

    const root = process.cwd();
    const filesToCheck = [
      'src/lib/customization.ts',
      'src/lib/firestoreSync.ts',
      'src/lib/cart.ts',
      'src/lib/authoritativePricing.ts',
      'src/App.tsx',
      'src/components/CheckoutPage.tsx',
    ];
    for (const rel of filesToCheck) {
      const content = fs.readFileSync(path.resolve(root, rel), 'utf8');
      assert(
        !/\b99\b/.test(content),
        `File ${rel} contains no hardcoded 99 item-quantity cap`,
      );
    }
  });

  console.log(`\nStage 04O.10D-1 Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main().catch((err) => {
  console.error('Unhandled error in stage04o10d.test.ts:', err);
  process.exit(1);
});
