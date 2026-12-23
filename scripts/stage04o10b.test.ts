import fs from 'node:fs';
import path from 'node:path';
import {
  buildOrderRequestItemsFromCart,
  buildWhatsAppRequestLinesFromCart,
} from '../src/components/CheckoutPage';
import { COPY } from '../src/data/i18n';
import {
  auditCartItemAgainstLiveCatalog,
  DEFAULT_COFFEE_OPTIONS,
  evaluateCheckoutVerificationState,
  getMaxAllowedQtyForItem,
  MAX_CART_LINE_ITEMS,
  MAX_ITEM_CUSTOMIZATIONS_CAP,
  MAX_ITEM_QUANTITY_CAP,
  MAX_LINE_NOTE_LENGTH,
} from '../src/lib/customization';
import {
  buildCustomerOrderRequestPayload,
  evaluateMenuDocStock,
  isMenuItemInStock,
  mapMenuDocToMenuItem,
  MAX_ORDER_NOTE_LENGTH,
  MAX_ORDER_REQUEST_ITEMS,
  MAX_STOCK_QUANTITY,
  OrderRequestError,
  submitCustomerOrderRequest,
} from '../src/lib/firestoreSync';
import {
  formatOrderRequestItemBadges,
  resolveOwnerScopedOrderLookup,
} from '../src/lib/orderLookup';
import { buildBilingualOrderRequestWhatsAppSummary } from '../src/lib/whatsapp';
import type {
  CartItem,
  MenuItem,
  Order,
  OrderRequest,
  ProductCustomizationConfig,
} from '../src/types';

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
  console.log('Running Stage 04O.10B Customer QA Integration Remediation Regression Tests...\n');

  await runTest('1. Stock evaluation rejects non-boolean inStock, conflicting stock fields, unrecognized stockStatus, and > 100000', () => {
    assertEqual(
      evaluateMenuDocStock({ inStock: 'true' }).isAvailable,
      false,
      'String "true" inStock must fail closed',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: 1 }).isAvailable,
      false,
      'Numeric 1 inStock must fail closed',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: true, outOfStock: 'false' }).isAvailable,
      false,
      'Non-boolean outOfStock must fail closed',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: true, isAvailable: 'yes' }).isAvailable,
      false,
      'Non-boolean isAvailable must fail closed',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: true, stockStatus: 'maybe' }).isAvailable,
      false,
      'Unrecognized stockStatus must fail closed',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: true, stockStatus: 'in_stock' }).isAvailable,
      true,
      'Recognized in_stock stockStatus passes',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: true, stockQuantity: MAX_STOCK_QUANTITY + 1 }).isAvailable,
      false,
      'stockQuantity > 100000 must fail closed',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: true, stockQuantity: 10, stockCount: 3 }).isAvailable,
      false,
      'Conflicting stockQuantity vs stockCount must fail closed',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: true, stockQuantity: 4, stockCount: 4 }).isAvailable,
      true,
      'Matching stockQuantity and stockCount passes',
    );
    assertEqual(
      evaluateMenuDocStock({ inStock: true, stockQuantity: 4, stockCount: 4 }).canonicalStockQuantity,
      4,
      'Canonical stock quantity equals matching value',
    );
  });

  await runTest('2. Missing numeric stock preserves unmanaged availability without inventing 0 or stock cap', () => {
    const unmanaged = mapMenuDocToMenuItem(
      'cotd-small',
      { name: 'Coffee of the Day – Small', category: 'Coffee of the Day', price: 6, inStock: true },
      '',
    );
    assertEqual(unmanaged.inStock, true, 'Unmanaged item stays available');
    assertEqual(unmanaged.stockQuantity, undefined, 'Unmanaged item does not invent stockQuantity=0');
    assertEqual(getMaxAllowedQtyForItem(unmanaged), MAX_ITEM_QUANTITY_CAP, 'Unmanaged cap falls back to 50');
    assertEqual(isMenuItemInStock({ inStock: true }), true, 'isMenuItemInStock true for valid unmanaged doc');
  });

  await runTest('3. Quantity selectors & SKU aggregation block exceeding stockQuantity across split lines and cap at 50', () => {
    const limitedMenu = makeMenuItem({ id: 'food-croissant', inStock: true, stockQuantity: 3 });
    assertEqual(getMaxAllowedQtyForItem(limitedMenu), 3, 'Max allowed qty respects stockQuantity=3');
    assertEqual(
      getMaxAllowedQtyForItem(makeMenuItem({ id: 'x', inStock: true, stockQuantity: 500 })),
      50,
      'High stock still capped at 50 per item',
    );

    const lineHot = makeCartItem({
      cartKey: 'food-croissant::hot::',
      itemId: 'food-croissant',
      quantity: 2,
    });
    const lineCold = makeCartItem({
      cartKey: 'food-croissant::cold::',
      itemId: 'food-croissant',
      quantity: 2,
    });

    const summary = evaluateCheckoutVerificationState(
      [lineHot, lineCold],
      new Map([[limitedMenu.id, limitedMenu]]),
      { [limitedMenu.id]: { config: null, status: 'none' } },
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(summary.hasBlockingReview, true, 'Combined SKU qty 4 > stockQuantity 3 blocks checkout');
    assertEqual(summary.blockedReasonKey, 'cartReviewSubmitBlocked', 'Blocked reason set cleanly');
    const firstAudit = summary.auditMap.get(lineHot.cartKey);
    assert(
      firstAudit?.reasons.some((r) => r.code === 'insufficient_stock'),
      'Audit reports insufficient_stock reason',
    );
  });

  await runTest('4. Missing/unconfigured live catalog item (e.g. unseeded COTD) fails closed as item_unavailable', () => {
    const cotdCart = makeCartItem({
      cartKey: 'cotd-small::hot::',
      itemId: 'cotd-small',
      price: 6,
      quantity: 1,
    });
    const otherMenu = makeMenuItem({ id: 'espresso-latte', price: 14, inStock: true });

    const summary = evaluateCheckoutVerificationState(
      [cotdCart],
      new Map([[otherMenu.id, otherMenu]]),
      { [cotdCart.itemId]: { config: null, status: 'none' } },
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(summary.hasBlockingReview, true, 'Missing live COTD doc blocks checkout when catalog loaded');
    assert(
      summary.auditMap.get(cotdCart.cartKey)?.reasons.some((r) => r.code === 'item_unavailable'),
      'Reason is item_unavailable',
    );
  });

  await runTest('5. Max 5 items & max 8 customizations enforced in checkout verification and payload builder', () => {
    assertEqual(MAX_CART_LINE_ITEMS, 5, 'Cart line item cap is 5');
    assertEqual(MAX_ORDER_REQUEST_ITEMS, 5, 'Payload order items cap is 5');
    assertEqual(MAX_ITEM_CUSTOMIZATIONS_CAP, 8, 'Customizations cap is 8');

    const menuMap = new Map<string, MenuItem>();
    const liveConfigs: Record<string, { config: ProductCustomizationConfig | null; status: 'none' }> = {};
    const sixCart: CartItem[] = Array.from({ length: 6 }, (_, idx) => {
      const id = `item-${idx}`;
      menuMap.set(id, makeMenuItem({ id, price: 10, inStock: true }));
      liveConfigs[id] = { config: null, status: 'none' };
      return makeCartItem({ cartKey: `${id}::`, itemId: id, price: 10, quantity: 1 });
    });

    const summary6 = evaluateCheckoutVerificationState(
      sixCart,
      menuMap,
      liveConfigs,
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(summary6.exceedsMaxOrderItems, true, '6 cart lines flagged as exceeding 5');
    assertEqual(
      summary6.blockedReasonKey,
      'cartReviewMaxItemsExceeded',
      'Checkout blocked with cartReviewMaxItemsExceeded',
    );

    let itemsRejected = false;
    try {
      buildCustomerOrderRequestPayload(
        {
          orderType: 'pickup',
          customerName: 'Ali',
          customerPhone: '0551234567',
          items: Array.from({ length: 6 }, (_, i) => ({ itemId: `item-${i}`, quantity: 1 })),
        },
        'uid_1',
        'req_max_items_001',
      );
    } catch (err) {
      itemsRejected = err instanceof OrderRequestError && err.reasonCode === 'ITEMS_COUNT_OUT_OF_RANGE';
    }
    assert(itemsRejected, 'Payload rejects > 5 items explicitly with ITEMS_COUNT_OUT_OF_RANGE');

    let customRejected = false;
    try {
      buildCustomerOrderRequestPayload(
        {
          orderType: 'pickup',
          customerName: 'Ali',
          customerPhone: '0551234567',
          items: [
            {
              itemId: 'espresso-flat-white',
              quantity: 1,
              selectedCustomizations: Array.from({ length: 9 }, (_, i) => ({
                groupId: `g-${i}`,
                optionId: `o-${i}`,
              })),
            },
          ],
        },
        'uid_1',
        'req_max_cust_001',
      );
    } catch (err) {
      customRejected =
        err instanceof OrderRequestError && err.reasonCode === 'CUSTOMIZATIONS_COUNT_OUT_OF_RANGE';
    }
    assert(customRejected, 'Payload rejects > 8 customizations explicitly instead of truncating');
  });

  await runTest('6. Special instructions disabled and >160 / >220 note bounds reject explicitly without silent loss', () => {
    const disabledConfig: ProductCustomizationConfig = {
      productId: 'espresso-flat-white',
      enabled: true,
      schemaVersion: 1,
      allowSpecialInstructions: false,
      groups: [],
    };
    const itemWithNote = makeCartItem({ note: 'Extra hot please' });
    const auditDisabled = auditCartItemAgainstLiveCatalog(
      itemWithNote,
      makeMenuItem(),
      disabledConfig,
      true,
      DEFAULT_COFFEE_OPTIONS,
      'ready',
    );
    assertEqual(auditDisabled.status, 'review_required', 'Disabled special instructions flagged in cart');
    assert(
      auditDisabled.reasons.some((r) => r.code === 'special_instructions_disabled'),
      'Reason includes special_instructions_disabled',
    );

    const over160 = 'a'.repeat(MAX_LINE_NOTE_LENGTH + 1);
    const requestItems = buildOrderRequestItemsFromCart([makeCartItem({ note: over160 })]);
    assertEqual(
      requestItems[0].specialInstructions?.length,
      MAX_LINE_NOTE_LENGTH + 1,
      'buildOrderRequestItemsFromCart does not silently slice >160 chars',
    );

    let lineNoteRejected = false;
    try {
      buildCustomerOrderRequestPayload(
        {
          orderType: 'pickup',
          customerName: 'Sara',
          customerPhone: '0551234567',
          items: requestItems,
        },
        'uid_1',
        'req_note_161_001',
      );
    } catch (err) {
      lineNoteRejected =
        err instanceof OrderRequestError && err.reasonCode === 'SPECIAL_INSTRUCTIONS_TOO_LONG';
    }
    assert(lineNoteRejected, 'Payload rejects specialInstructions > 160 explicitly');

    let orderNoteRejected = false;
    try {
      buildCustomerOrderRequestPayload(
        {
          orderType: 'pickup',
          customerName: 'Sara',
          customerPhone: '0551234567',
          orderNote: 'b'.repeat(MAX_ORDER_NOTE_LENGTH + 1),
          items: [{ itemId: 'espresso-flat-white', quantity: 1 }],
        },
        'uid_1',
        'req_note_221_001',
      );
    } catch (err) {
      orderNoteRejected =
        err instanceof OrderRequestError && err.reasonCode === 'ORDER_NOTE_TOO_LONG';
    }
    assert(orderNoteRejected, 'Payload rejects orderNote > 220 explicitly');
  });

  await runTest('7. SelectedSizeId survival & legacy-milk/milkOption deduplication across payload, WhatsApp, and tracker', () => {
    const cartWithMilkAndSize: CartItem[] = [
      makeCartItem({
        itemId: 'cotd-small',
        customizations: [
          {
            groupId: 'legacy-milk',
            groupName: 'Milk Selection',
            optionId: 'coconut',
            optionName: 'Coconut Milk',
            optionNameAr: 'حليب جوز الهند',
            additionalPrice: 3,
          },
          {
            groupId: 'size',
            groupName: 'Size',
            optionId: 'small',
            optionName: 'Small',
            optionNameAr: 'صغير',
            additionalPrice: 0,
          },
        ],
      }),
    ];

    const payload = buildCustomerOrderRequestPayload(
      {
        orderType: 'pickup',
        customerName: 'Noura',
        customerPhone: '0551234567',
        items: buildOrderRequestItemsFromCart(cartWithMilkAndSize),
      },
      'uid_dedup_1',
      'req_dedup_001',
    );
    assertEqual(payload.items[0].selectedSizeId, 'small', 'selectedSizeId preserved');
    assertEqual(payload.items[0].milkOption, undefined, 'milkOption omitted when selectedCustomizations has milk');

    const waLines = buildWhatsAppRequestLinesFromCart(cartWithMilkAndSize);
    assertEqual(waLines[0].milkOption, undefined, 'WhatsApp line omits duplicate milkOption');
    assertEqual(waLines[0].selectedSizeId, undefined, 'WhatsApp line omits duplicate selectedSizeId');
    const waUrl = buildBilingualOrderRequestWhatsAppSummary({
      requestNumber: 'REQ-DEDUP',
      requestId: 'req_dedup_001',
      items: waLines,
      customerName: 'Noura',
      customerPhone: '0551234567',
    });
    const decodedWa = decodeURIComponent(waUrl);
    const milkMatches = decodedWa.match(/Coconut Milk/g) ?? [];
    assertEqual(milkMatches.length, 1, 'WhatsApp text prints Coconut Milk only once');

    const trackerBadges = formatOrderRequestItemBadges({
      itemId: 'cotd-small',
      quantity: 1,
      selectedSizeId: 'small',
      milkOption: 'coconut',
      selectedCustomizations: [
        { groupId: 'legacy-milk', optionId: 'coconut' },
        { groupId: 'size', optionId: 'small' },
      ],
    });
    assertEqual(
      JSON.stringify(trackerBadges),
      JSON.stringify(['coconut', 'small']),
      'Tracker item badges deduplicate milkOption and selectedSizeId against selectedCustomizations',
    );

    let conflictRejected = false;
    try {
      buildCustomerOrderRequestPayload(
        {
          orderType: 'pickup',
          customerName: 'Noura',
          customerPhone: '0551234567',
          items: [
            {
              itemId: 'cotd-small',
              quantity: 1,
              milkOption: 'regular',
              selectedCustomizations: [{ groupId: 'legacy-milk', optionId: 'coconut' }],
            },
          ],
        },
        'uid_dedup_1',
        'req_conflict_001',
      );
    } catch (err) {
      conflictRejected =
        err instanceof OrderRequestError && err.reasonCode === 'CONFLICTING_MILK_SELECTION';
    }
    assert(conflictRejected, 'Conflicting milkOption + legacy-milk fails closed');
  });

  await runTest('8. Order request payload invariants & Rules compatibility (no fabricated idempotencyKey field)', async () => {
    let capturedDoc: Record<string, unknown> | undefined;
    await submitCustomerOrderRequest(
      {
        requestId: 'req_rules_compat_001',
        orderType: 'pickup',
        customerName: 'Faisal',
        customerPhone: '0551234567',
        items: [{ itemId: 'cotd-small', quantity: 2 }],
        lang: 'ar',
      },
      {
        ensureSession: async () => ({ user: { uid: 'uid_compat_1' } }),
        getExistingRequest: async () => null,
        createRequestDoc: async (_id, data) => {
          capturedDoc = data;
        },
        serverTimestampValue: () => 'SERVER_TS',
      },
    );
    assert(capturedDoc !== undefined, 'Payload captured');
    const docData = capturedDoc!;
    assertEqual(docData.orderType, 'pickup', 'orderType is pickup');
    assertEqual(docData.currency, 'SAR', 'currency is SAR');
    assertEqual(docData.status, 'pending_review', 'status is pending_review');
    assert(!('idempotencyKey' in docData), 'No extra idempotencyKey key added outside Rules hasOnly allowlist');
    assert(!('totalBill' in docData) && !('price' in docData), 'No client authoritative prices sent');
  });

  await runTest('9. Owner-scoped lookup supports Doc ID, PM-XXXXXX, REQ-..., enforces cross-customer isolation, and auto-resolves promoted orders', () => {
    const ownedOrder: Order = {
      id: 'ord_owner_1',
      orderNumber: 'PM-2045',
      customerUid: 'uid_owner',
      orderType: 'pickup',
      customerName: 'Omar',
      customerPhone: '0551234567',
      items: [],
      total: 15,
      status: 'Preparing',
      sourceRequestId: 'req_owner_promoted',
      requestReference: 'REQ-261211-AAAA',
    };
    const pendingReq: OrderRequest = {
      id: 'req_owner_pending',
      requestId: 'req_owner_pending',
      requestReference: 'REQ-261211-BBBB',
      requestNumber: 'REQ-261211-BBBB',
      customerUid: 'uid_owner',
      customerName: 'Omar',
      customerContact: '0551234567',
      orderType: 'pickup',
      currency: 'SAR',
      items: [],
      status: 'pending_review',
    };
    const promotedReq: OrderRequest = {
      id: 'req_owner_promoted',
      requestId: 'req_owner_promoted',
      requestReference: 'REQ-261211-AAAA',
      requestNumber: 'REQ-261211-AAAA',
      customerUid: 'uid_owner',
      customerName: 'Omar',
      customerContact: '0551234567',
      orderType: 'pickup',
      currency: 'SAR',
      items: [],
      status: 'order_created',
      approvedOrderId: 'ord_owner_1',
      approvedOrderNumber: 'PM-2045',
    };
    const foreignOrder: Order = {
      id: 'ord_foreign_9',
      orderNumber: 'PM-9999',
      customerUid: 'uid_other_customer',
      orderType: 'pickup',
      customerName: 'Other',
      customerPhone: '0500000000',
      items: [],
      total: 20,
      status: 'Ready',
    };

    const byPm = resolveOwnerScopedOrderLookup({
      query: 'pm-2045',
      customerUid: 'uid_owner',
      orders: [ownedOrder, foreignOrder],
      requests: [pendingReq, promotedReq],
    });
    assertEqual(byPm.status, 'found', 'Case-insensitive PM-XXXXXX lookup succeeds');
    assertEqual(byPm.targetId, 'ord_owner_1', 'PM lookup resolves to owned order ID');

    const byReqPending = resolveOwnerScopedOrderLookup({
      query: 'REQ-261211-BBBB',
      customerUid: 'uid_owner',
      orders: [ownedOrder],
      requests: [pendingReq, promotedReq],
    });
    assertEqual(byReqPending.status, 'found', 'REQ lookup finds pending request');
    assertEqual(byReqPending.targetKind, 'request', 'Pending REQ stays request kind');

    const byReqPromoted = resolveOwnerScopedOrderLookup({
      query: 'req-261211-aaaa',
      customerUid: 'uid_owner',
      orders: [ownedOrder],
      requests: [pendingReq, promotedReq],
    });
    assertEqual(byReqPromoted.status, 'found', 'Promoted REQ lookup succeeds');
    assertEqual(byReqPromoted.targetId, 'ord_owner_1', 'Promoted REQ automatically resolves to approvedOrderId');
    assertEqual(byReqPromoted.targetKind, 'order', 'Promoted REQ targets live order');

    const foreignDenied = resolveOwnerScopedOrderLookup({
      query: 'PM-9999',
      customerUid: 'uid_owner',
      orders: [ownedOrder, foreignOrder],
      requests: [],
    });
    assertEqual(foreignDenied.status, 'not_found', 'Foreign customer order never leaks');

    const unauth = resolveOwnerScopedOrderLookup({
      query: 'PM-2045',
      customerUid: null,
      orders: [ownedOrder],
      requests: [],
    });
    assertEqual(unauth.status, 'unauthenticated', 'Unauthenticated lookup returns unauthenticated');

    const permDenied = resolveOwnerScopedOrderLookup({
      query: 'PM-9999',
      customerUid: 'uid_owner',
      orders: [],
      requests: [],
      permissionDenied: true,
    });
    assertEqual(permDenied.status, 'unauthorized', 'Permission-denied flag returns unauthorized');
  });

  await runTest('10. Bilingual i18n keys for Stage 04O.10B remain populated and clean', () => {
    const requiredKeys: Array<keyof typeof COPY.en> = [
      'cartReviewInsufficientStock',
      'cartReviewMaxQty',
      'cartReviewMaxCustomizations',
      'cartReviewSpecialInstructionsDisabled',
      'cartReviewSpecialInstructionsTooLong',
      'cartReviewMaxItemsExceeded',
      'cartClearLineNoteBtn',
      'stockRemainingBadge',
      'stockLimitToast',
      'maxCartLinesToast',
      'errOrderNoteTooLong',
      'trackLookupNotFound',
      'trackLookupUnauthorized',
      'trackLookupSignInRequired',
      'trackLookupSearching',
    ];
    for (const key of requiredKeys) {
      assert(typeof COPY.en[key] === 'string' && COPY.en[key].trim().length > 0, `en.${key} present`);
      assert(typeof COPY.ar[key] === 'string' && COPY.ar[key].trim().length > 0, `ar.${key} present`);
    }

    const checkoutSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/CheckoutPage.tsx'),
      'utf8',
    );
    assert(
      checkoutSrc.includes('onClearCart()'),
      'CheckoutPage still clears cart strictly on success path',
    );
  });

  console.log(`\nStage 04O.10B Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main().catch((err) => {
  console.error('Unhandled error in stage04o10b.test.ts:', err);
  process.exit(1);
});
