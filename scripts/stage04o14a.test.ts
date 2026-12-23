import type { GoogleAuthProvider, User } from 'firebase/auth';
import { COPY } from '../src/data/i18n';
import {
  calculateAuthoritativeOrderRequestPricing,
  inspectOrderRequestVerification,
  validateAndPriceOrderRequestItem,
} from '../src/lib/authoritativePricing';
import {
  migrateAndValidateLegacyCart,
  migrateLegacyCartItems,
  planCartAddItem,
  planCartUpdateQty,
  planReorderCart,
  validateCartLimits,
} from '../src/lib/cart';
import {
  DEFAULT_COFFEE_OPTIONS,
  evaluateCheckoutVerificationState,
  MAX_CART_LINE_ITEMS,
  MAX_ITEM_CUSTOMIZATIONS_CAP,
  MAX_ITEM_QUANTITY_CAP,
  validateCustomizationSelections,
} from '../src/lib/customization';
import {
  GoogleAuthFlowError,
  signInWithGooglePreservingGuest,
  type GoogleSignInAdapter,
} from '../src/lib/firebase';
import {
  buildCallableCreateOrderPayload,
  buildCanonicalOrderPayload,
  buildCustomerOrderRequestPayload,
  mapOrderRequestSnapshot,
  mapOrderSnapshot,
  OrderRequestError,
} from '../src/lib/firestoreSync';
import { getOrderStatusLabel } from '../src/lib/format';
import {
  canTransitionOrderStatus,
  isTerminalOrderStatus,
  normalizeOrderStatus,
  reconcileOrderListWithTerminalGuard,
  reconcileOrderWithTerminalGuard,
  shouldRingOrderReadyAlarm,
  TERMINAL_ORDER_STATUSES,
} from '../src/lib/orderStatus';
import type {
  CartItem,
  MenuItem,
  Order,
  OrderLineItem,
  OrderStatus,
  ProductCustomizationConfig,
  SelectedCustomizationItem,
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

function makeFakeUser(overrides: Partial<User> = {}): User {
  return {
    uid: overrides.uid ?? 'guest_uid_123',
    isAnonymous: overrides.isAnonymous ?? true,
    emailVerified: overrides.emailVerified ?? false,
    email: overrides.email ?? null,
    displayName: overrides.displayName ?? null,
    providerData: overrides.providerData ?? [],
  } as unknown as User;
}

function makeMenuItem(overrides: Partial<MenuItem> = {}): MenuItem {
  return {
    id: overrides.id ?? 'espresso-latte',
    name: overrides.name ?? 'Latte',
    nameEn: overrides.nameEn ?? 'Latte',
    nameAr: overrides.nameAr ?? 'لاتيه',
    description: '',
    price: overrides.price ?? 14,
    category: overrides.category ?? 'Espresso',
    imageUrl: '',
    inStock: overrides.inStock ?? true,
    stockQuantity: overrides.stockQuantity,
    stockCount: overrides.stockCount,
  };
}

function makeCartItem(overrides: Partial<CartItem> = {}): CartItem {
  return {
    cartKey: overrides.cartKey ?? 'espresso-latte::hot::',
    itemId: overrides.itemId ?? 'espresso-latte',
    name: overrides.name ?? 'Latte',
    nameEn: overrides.nameEn ?? 'Latte',
    nameAr: overrides.nameAr ?? 'لاتيه',
    price: overrides.price ?? 14,
    basePrice: overrides.basePrice ?? 14,
    customizationTotal: overrides.customizationTotal ?? 0,
    customizations: overrides.customizations,
    imageUrl: '',
    quantity: overrides.quantity ?? 1,
    note: overrides.note ?? '',
    temp: overrides.temp,
  };
}

function makeSelections(count: number): SelectedCustomizationItem[] {
  return Array.from({ length: count }, (_, idx) => ({
    groupId: `grp-${idx}`,
    groupName: `Group ${idx}`,
    optionId: `opt-${idx}`,
    optionName: `Option ${idx}`,
    additionalPrice: 1,
  }));
}

async function main() {
  console.log('Running Stage 04O.14A Customer QA Remediation Regression Tests...\n');

  // ==================== REM-01 TESTS ====================

  await runTest('REM-01.1 Anonymous guest uses linkWithPopup and preserves exact guest UID', async () => {
    const guestUser = makeFakeUser({ uid: 'guest_preserved_001', isAnonymous: true });
    let linkCalled = 0;
    let popupCalled = 0;
    let currentUser: User | null = guestUser;

    const adapter: GoogleSignInAdapter = {
      getCurrentUser: () => currentUser,
      createProvider: () => ({}) as GoogleAuthProvider,
      linkWithPopup: async (user) => {
        linkCalled += 1;
        currentUser = makeFakeUser({
          uid: user.uid,
          isAnonymous: false,
          email: 'guest@example.com',
          emailVerified: true,
        });
        return { user: currentUser };
      },
      signInWithPopup: async () => {
        popupCalled += 1;
        return { user: makeFakeUser({ uid: 'different_google_uid', isAnonymous: false }) };
      },
    };

    const result = await signInWithGooglePreservingGuest(adapter);
    assertEqual(linkCalled, 1, 'linkWithPopup called once');
    assertEqual(popupCalled, 0, 'signInWithPopup must NOT be called for anonymous user');
    assertEqual(result.uid, 'guest_preserved_001', 'Linked Google user keeps exact guest UID');
    assertEqual(result.isAnonymous, false, 'Linked user is no longer anonymous');
  });

  await runTest('REM-01.2 auth/provider-already-linked recovers safely without switching UID', async () => {
    const guestUser = makeFakeUser({ uid: 'guest_already_linked', isAnonymous: true });
    let popupCalled = 0;

    const adapter: GoogleSignInAdapter = {
      getCurrentUser: () => guestUser,
      createProvider: () => ({}) as GoogleAuthProvider,
      linkWithPopup: async () => {
        throw { code: 'auth/provider-already-linked' };
      },
      signInWithPopup: async () => {
        popupCalled += 1;
        return { user: makeFakeUser({ uid: 'other_uid', isAnonymous: false }) };
      },
    };

    const recovered = await signInWithGooglePreservingGuest(adapter);
    assertEqual(popupCalled, 0, 'signInWithPopup not called on provider-already-linked');
    assertEqual(recovered.uid, 'guest_already_linked', 'Preserves existing UID safely');
  });

  await runTest('REM-01.3 auth/credential-already-in-use stops safely, preserves guest UID, and does NOT call signInWithPopup', async () => {
    const guestUser = makeFakeUser({ uid: 'guest_conflict_999', isAnonymous: true });
    let popupCalled = 0;
    let currentUser: User | null = guestUser;

    const adapter: GoogleSignInAdapter = {
      getCurrentUser: () => currentUser,
      createProvider: () => ({}) as GoogleAuthProvider,
      linkWithPopup: async () => {
        throw { code: 'auth/credential-already-in-use', message: 'Already in use' };
      },
      signInWithPopup: async () => {
        popupCalled += 1;
        currentUser = makeFakeUser({ uid: 'existing_google_uid_switch', isAnonymous: false });
        return { user: currentUser };
      },
    };

    let caught: unknown = null;
    try {
      await signInWithGooglePreservingGuest(adapter);
    } catch (err) {
      caught = err;
    }

    assertEqual(popupCalled, 0, 'signInWithPopup must NEVER run after credential-already-in-use');
    assertEqual(currentUser?.uid, 'guest_conflict_999', 'Guest session UID stays unchanged');
    assert(
      caught instanceof GoogleAuthFlowError &&
        caught.code === 'auth/credential-already-in-use' &&
        caught.flowCode === 'credential-already-in-use',
      'Throws explicit GoogleAuthFlowError with credential-already-in-use',
    );
    assert(
      COPY.en.errGoogleCredentialAlreadyInUse.toLowerCase().includes('preserved') &&
        COPY.ar.errGoogleCredentialAlreadyInUse.includes('الحفاظ'),
      'Bilingual recovery messages explain preserved guest session',
    );
  });

  await runTest('REM-01.4 Popup cancellation and network failures preserve guest UID cleanly', async () => {
    const guestUser = makeFakeUser({ uid: 'guest_safe_cancel', isAnonymous: true });
    let popupCalled = 0;

    for (const [code, expectedFlow] of [
      ['auth/popup-closed-by-user', 'popup-cancelled'],
      ['auth/cancelled-popup-request', 'popup-cancelled'],
      ['auth/network-request-failed', 'network-error'],
    ] as const) {
      const adapter: GoogleSignInAdapter = {
        getCurrentUser: () => guestUser,
        createProvider: () => ({}) as GoogleAuthProvider,
        linkWithPopup: async () => {
          throw { code };
        },
        signInWithPopup: async () => {
          popupCalled += 1;
          return { user: makeFakeUser({ uid: 'wrong_uid' }) };
        },
      };

      let caught: unknown = null;
      try {
        await signInWithGooglePreservingGuest(adapter);
      } catch (err) {
        caught = err;
      }

      assertEqual(popupCalled, 0, `signInWithPopup skipped on ${code}`);
      assert(
        caught instanceof GoogleAuthFlowError &&
          caught.code === code &&
          caught.flowCode === expectedFlow,
        `Maps ${code} to ${expectedFlow}`,
      );
    }
  });

  await runTest('REM-01.5 Unauthenticated user proceeds with normal signInWithPopup', async () => {
    let linkCalled = 0;
    let popupCalled = 0;

    const adapter: GoogleSignInAdapter = {
      getCurrentUser: () => null,
      createProvider: () => ({}) as GoogleAuthProvider,
      linkWithPopup: async () => {
        linkCalled += 1;
        return { user: makeFakeUser() };
      },
      signInWithPopup: async () => {
        popupCalled += 1;
        return { user: makeFakeUser({ uid: 'fresh_google_uid', isAnonymous: false }) };
      },
    };

    const user = await signInWithGooglePreservingGuest(adapter);
    assertEqual(linkCalled, 0, 'linkWithPopup not called when no currentUser');
    assertEqual(popupCalled, 1, 'signInWithPopup called once when unauthenticated');
    assertEqual(user.uid, 'fresh_google_uid', 'Returns new Google signed-in user');
  });

  // ==================== REM-02 TESTS ====================

  await runTest('REM-02.1 Cart add/update enforce 5 items, 8 customizations, 1..50 integer qty without silent truncation/clamping', () => {
    const menuA = makeMenuItem({ id: 'espresso-latte', price: 14, inStock: true });

    // Valid boundaries: qty 1 and qty 50, 8 customizations, 5 distinct items
    const add50 = planCartAddItem({
      cart: [],
      item: menuA,
      liveItem: menuA,
      quantity: 50,
      note: '',
      customizationPayload: {
        basePrice: 14,
        optionsTotal: 8,
        unitPrice: 22,
        selectedItems: makeSelections(8),
      },
    });
    assert(add50.ok, 'Quantity 50 with 8 customizations allowed');
    if (add50.ok) {
      assertEqual(add50.cart[0].quantity, 50, 'Quantity stays 50');
      assertEqual(add50.cart[0].customizations?.length, 8, '8 customizations preserved');
    }

    // Invalid quantities: 0, -1, 1.5, NaN, Infinity, 51
    for (const badQty of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 51]) {
      const res = planCartAddItem({
        cart: [],
        item: menuA,
        liveItem: menuA,
        quantity: badQty,
        note: '',
      });
      assert(!res.ok, `planCartAddItem rejects invalid quantity ${String(badQty)}`);
    }

    // Reject 9 customizations explicitly
    const add9Cust = planCartAddItem({
      cart: [],
      item: menuA,
      liveItem: menuA,
      quantity: 1,
      note: '',
      customizationPayload: {
        basePrice: 14,
        optionsTotal: 9,
        unitPrice: 23,
        selectedItems: makeSelections(9),
      },
    });
    assert(!add9Cust.ok && add9Cust.error.code === 'MAX_CUSTOMIZATIONS_EXCEEDED', '9 customizations rejected');

    // Reject 6th distinct item explicitly without dropping or replacing
    const fiveLines = Array.from({ length: 5 }, (_, idx) =>
      makeCartItem({ cartKey: `item-${idx}::`, itemId: `item-${idx}`, quantity: 1 }),
    );
    const add6th = planCartAddItem({
      cart: fiveLines,
      item: makeMenuItem({ id: 'item-5', price: 10 }),
      liveItem: makeMenuItem({ id: 'item-5', price: 10 }),
      quantity: 1,
      note: '',
    });
    assert(!add6th.ok && add6th.error.code === 'MAX_ITEMS_EXCEEDED', '6th cart line rejected without truncation');

    // Reject incrementing past 50 or fractional delta
    const at50Cart = [makeCartItem({ cartKey: 'espresso-latte::hot::', quantity: 50 })];
    const inc51 = planCartUpdateQty({ cart: at50Cart, cartKey: 'espresso-latte::hot::', delta: 1 });
    assert(!inc51.ok && inc51.error.code === 'MAX_QUANTITY_EXCEEDED', 'Cannot increment past 50');

    const decFrac = planCartUpdateQty({ cart: at50Cart, cartKey: 'espresso-latte::hot::', delta: 0.5 });
    assert(!decFrac.ok && decFrac.error.code === 'INVALID_QUANTITY', 'Fractional delta rejected');
  });

  await runTest('REM-02.2 Reorder & legacy migration never silently drop excess items or clamp invalid quantities', () => {
    const sixOrderLines: OrderLineItem[] = Array.from({ length: 6 }, (_, idx) => ({
      itemId: `item-${idx}`,
      name: `Item ${idx}`,
      price: 10,
      quantity: 1,
      note: '',
      imageUrl: '',
    }));

    const reorder6 = planReorderCart(sixOrderLines, []);
    assert(
      !reorder6.ok && reorder6.error.code === 'MAX_ITEMS_EXCEEDED',
      'Reorder with 6 distinct lines fails with MAX_ITEMS_EXCEEDED instead of dropping the 6th line',
    );

    const reorder9Cust = planReorderCart([
      {
        itemId: 'espresso-latte',
        name: 'Latte',
        price: 20,
        quantity: 1,
        selectedCustomizations: makeSelections(9),
        note: '',
        imageUrl: '',
      },
    ]);
    assert(
      !reorder9Cust.ok && reorder9Cust.error.code === 'MAX_CUSTOMIZATIONS_EXCEEDED',
      'Reorder with 9 customizations fails explicitly',
    );

    for (const badQty of [0, -2, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 51]) {
      const badReorder = planReorderCart([
        {
          itemId: 'espresso-latte',
          name: 'Latte',
          price: 14,
          quantity: badQty,
          note: '',
          imageUrl: '',
        },
      ]);
      assert(!badReorder.ok, `Reorder rejects invalid qty ${String(badQty)} without clamping`);
    }

    // Valid reorder of 5 distinct lines succeeds cleanly
    const valid5 = planReorderCart(sixOrderLines.slice(0, 5), []);
    assert(valid5.ok && valid5.cart.length === 5, 'Valid 5-item reorder succeeds');

    // Legacy cart migration never drops >5 lines or >8 customizations and flags them clearly
    const sixCartLines = Array.from({ length: 6 }, (_, idx) =>
      makeCartItem({ cartKey: `legacy-${idx}::`, itemId: `legacy-${idx}`, quantity: 1 }),
    );
    const strictMig = migrateAndValidateLegacyCart([
      ...sixCartLines,
      makeCartItem({
        cartKey: 'bad-cust::',
        itemId: 'bad-cust',
        quantity: 0,
        customizations: makeSelections(9),
      }),
    ]);
    assertEqual(strictMig.items.length, 7, 'migrateAndValidateLegacyCart never silently drops excess lines');
    assert(
      strictMig.issues.some((i) => i.code === 'MAX_ITEMS_EXCEEDED') &&
        strictMig.issues.some((i) => i.code === 'INVALID_QUANTITY') &&
        strictMig.issues.some((i) => i.code === 'MAX_CUSTOMIZATIONS_EXCEEDED'),
      'Migration validator reports MAX_ITEMS_EXCEEDED, INVALID_QUANTITY, and MAX_CUSTOMIZATIONS_EXCEEDED',
    );

    const compatMig = migrateLegacyCartItems([
      ...sixCartLines,
      makeCartItem({ cartKey: 'zero::', itemId: 'zero-item', quantity: 0 }),
    ]);
    assertEqual(compatMig.length, 7, 'migrateLegacyCartItems keeps all lines without truncation');
    assertEqual(compatMig[6].quantity, 0, 'migrateLegacyCartItems does not coerce 0 to 1');
  });

  await runTest('REM-02.3 Checkout verification, modal selection validation, payload builders, and Customer pricing enforce 5/8/1..50', () => {
    const customConfig: ProductCustomizationConfig = {
      productId: 'espresso-latte',
      enabled: true,
      schemaVersion: 1,
      groups: [
        {
          id: 'addons',
          name: 'Addons',
          type: 'multiple',
          required: false,
          minSelections: 0,
          maxSelections: 10,
          displayOrder: 0,
          enabled: true,
          options: Array.from({ length: 10 }, (_, idx) => ({
            id: `opt-${idx}`,
            name: `Opt ${idx}`,
            additionalPrice: 1,
            enabled: true,
            displayOrder: idx,
          })),
        },
      ],
    };

    const modal8 = validateCustomizationSelections(customConfig, {
      addons: Array.from({ length: 8 }, (_, idx) => `opt-${idx}`),
    });
    assert(modal8.valid && !modal8.exceedsTotalCustomizationsLimit, 'Modal validation allows 8 customizations');

    const modal9 = validateCustomizationSelections(customConfig, {
      addons: Array.from({ length: 9 }, (_, idx) => `opt-${idx}`),
    });
    assert(!modal9.valid && modal9.exceedsTotalCustomizationsLimit, 'Modal validation blocks 9 customizations');

    // Payload builders reject 6 items and 9 customizations (even if malformed before filtering) without .slice()
    const payload5 = buildCustomerOrderRequestPayload(
      {
        orderType: 'pickup',
        customerName: 'Lama',
        customerPhone: '0551234567',
        items: Array.from({ length: 5 }, (_, idx) => ({
          itemId: `espresso-latte-${idx}`,
          quantity: idx === 0 ? 50 : 1,
          selectedCustomizations:
            idx === 0
              ? Array.from({ length: 8 }, (_, cIdx) => ({ groupId: `g-${cIdx}`, optionId: `o-${cIdx}` }))
              : undefined,
        })),
      },
      'uid_boundary_ok',
      'req_boundary_5_8_50',
    );
    assertEqual(payload5.items.length, 5, 'Payload allows 5 items');
    assertEqual(payload5.items[0].quantity, 50, 'Payload allows qty 50');
    assertEqual(payload5.items[0].selectedCustomizations?.length, 8, 'Payload allows 8 customizations');

    let raw9Rejected = false;
    try {
      buildCustomerOrderRequestPayload(
        {
          orderType: 'pickup',
          customerName: 'Lama',
          customerPhone: '0551234567',
          items: [
            {
              itemId: 'espresso-latte',
              quantity: 1,
              selectedCustomizations: [
                ...Array.from({ length: 8 }, (_, cIdx) => ({ groupId: `g-${cIdx}`, optionId: `o-${cIdx}` })),
                { groupId: '', optionId: '' },
              ],
            },
          ],
        },
        'uid_boundary_ok',
        'req_raw_9_rejected',
      );
    } catch (err) {
      raw9Rejected =
        err instanceof OrderRequestError && err.reasonCode === 'CUSTOMIZATIONS_COUNT_OUT_OF_RANGE';
    }
    assert(raw9Rejected, 'Payload rejects raw 9-element selectedCustomizations array before filtering');

    // Canonical & Callable builders reject > 5 items and > 8 customizations cleanly
    let canonical6Failed = false;
    try {
      buildCanonicalOrderPayload(
        {
          orderType: 'pickup',
          customerName: 'Lama',
          customerPhone: '0551234567',
          items: Array.from({ length: 6 }, (_, i) => ({
            itemId: `item-${i}`,
            name: 'Item',
            price: 10,
            quantity: 1,
            note: '',
            imageUrl: '',
          })),
          total: 60,
        },
        'uid_canonical_1',
        'PM-100001',
      );
    } catch {
      canonical6Failed = true;
    }
    assert(canonical6Failed, 'buildCanonicalOrderPayload rejects > 5 items');

    let callable9CustomFailed = false;
    try {
      buildCallableCreateOrderPayload({
        idempotencyKey: 'idem_9_customs_test',
        orderType: 'pickup',
        customerName: 'Lama',
        customerPhone: '0551234567',
        items: [
          {
            itemId: 'espresso-latte',
            name: 'Latte',
            price: 14,
            quantity: 1,
            selectedCustomizations: makeSelections(9),
            note: '',
            imageUrl: '',
          },
        ],
        total: 14,
      });
    } catch (err) {
      callable9CustomFailed =
        err instanceof OrderRequestError && err.reasonCode === 'CUSTOMIZATIONS_COUNT_OUT_OF_RANGE';
    }
    assert(callable9CustomFailed, 'buildCallableCreateOrderPayload rejects > 8 customizations');

    // Customer internal authoritativePricing enforces 5 items & 8 customizations too
    const catalog = {
      getMenuDoc: () => ({ id: 'espresso-latte', name: 'Latte', price: 14, inStock: true }),
      getCustomizationDoc: () => customConfig,
      coffeeOptions: DEFAULT_COFFEE_OPTIONS,
    };

    let auth6Rejected = false;
    try {
      calculateAuthoritativeOrderRequestPricing(
        {
          requestId: 'req_auth_6',
          orderType: 'pickup',
          currency: 'SAR',
          items: Array.from({ length: 6 }, () => ({ itemId: 'espresso-latte', quantity: 1 })),
        },
        catalog,
      );
    } catch {
      auth6Rejected = true;
    }
    assert(auth6Rejected, 'authoritativePricing rejects > 5 items');

    const inspected6 = inspectOrderRequestVerification(
      {
        requestId: 'req_inspect_6',
        orderType: 'pickup',
        currency: 'SAR',
        items: Array.from({ length: 6 }, () => ({ itemId: 'espresso-latte', quantity: 1 })),
      },
      catalog,
    );
    assert(
      !inspected6.canApprove && inspected6.issues.some((i) => i.code === 'ITEMS_COUNT_OUT_OF_RANGE'),
      'inspectOrderRequestVerification flags > 5 items explicitly',
    );

    let auth9CustRejected = false;
    try {
      validateAndPriceOrderRequestItem(
        {
          itemId: 'espresso-latte',
          quantity: 1,
          selectedCustomizations: Array.from({ length: 9 }, (_, i) => ({
            groupId: 'addons',
            optionId: `opt-${i}`,
          })),
        },
        { id: 'espresso-latte', name: 'Latte', price: 14, inStock: true },
        customConfig,
        DEFAULT_COFFEE_OPTIONS,
      );
    } catch {
      auth9CustRejected = true;
    }
    assert(auth9CustRejected, 'validateAndPriceOrderRequestItem rejects > 8 customizations');

    // Checkout verification flags fractional / zero / negative quantities explicitly
    const menuMap = new Map([['espresso-latte', makeMenuItem()]]);
    for (const badQty of [0, -1, 1.5, Number.NaN, 51]) {
      const summary = evaluateCheckoutVerificationState(
        [makeCartItem({ quantity: badQty })],
        menuMap,
        { 'espresso-latte': { config: null, status: 'none' } },
        DEFAULT_COFFEE_OPTIONS,
      );
      assert(summary.hasBlockingReview, `Checkout verification blocks invalid qty ${String(badQty)}`);
    }
  });

  await runTest('REM-02.4 Stage 04O.14C strict quantity limits across migration, payload builders, and snapshot mapper', () => {
    const validQtys = [1, 50];
    const invalidQtys = [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 51, 99];

    // 1. migrateLegacyCartItems: preserves valid 1..50, never clamps >=51 or drops invalid
    const validMig = migrateLegacyCartItems([
      makeCartItem({ cartKey: 'a::', itemId: 'espresso-latte', quantity: 1 }),
      makeCartItem({ cartKey: 'b::', itemId: 'cotd-small', quantity: 50 }),
    ]);
    assertEqual(validMig[0].quantity, 1, 'migrateLegacyCartItems accepts 1');
    assertEqual(validMig[1].quantity, 50, 'migrateLegacyCartItems accepts 50');
    assertEqual(validateCartLimits(validMig).length, 0, 'Valid migrated cart has 0 issues');

    for (const badQty of invalidQtys) {
      const mig = migrateLegacyCartItems([
        makeCartItem({ cartKey: 'bad::', itemId: 'espresso-latte', quantity: badQty }),
      ]);
      assertEqual(mig.length, 1, `migrateLegacyCartItems preserves entry for qty ${String(badQty)}`);
      if (Number.isNaN(badQty)) {
        assert(Number.isNaN(mig[0].quantity), 'migrateLegacyCartItems preserves NaN');
      } else {
        assertEqual(mig[0].quantity, badQty, `migrateLegacyCartItems preserves ${String(badQty)} without clamping`);
      }
      const issues = validateCartLimits(mig);
      assert(issues.some((i) => i.code === 'INVALID_QUANTITY'), `validateCartLimits flags migrated ${String(badQty)}`);
    }

    const mergedOver50 = migrateLegacyCartItems([
      makeCartItem({ cartKey: 'dup::', itemId: 'espresso-latte', quantity: 30 }),
      makeCartItem({ cartKey: 'dup::', itemId: 'espresso-latte', quantity: 21 }),
    ]);
    assertEqual(mergedOver50[0].quantity, 51, 'Duplicate merge 30 + 21 preserves 51 without clamping');

    const mergedWithInvalid = migrateLegacyCartItems([
      makeCartItem({ cartKey: 'dup2::', itemId: 'espresso-latte', quantity: 10 }),
      makeCartItem({ cartKey: 'dup2::', itemId: 'espresso-latte', quantity: -5 }),
    ]);
    assert(Number.isNaN(mergedWithInvalid[0].quantity), 'Merging valid + negative yields NaN instead of masking invalid entry');

    // 2. buildCanonicalOrderPayload & buildCallableCreateOrderPayload: 1 & 50 pass; invalid reject with INVALID_QUANTITY
    for (const okQty of validQtys) {
      const canonicalOk = buildCanonicalOrderPayload(
        {
          orderType: 'pickup',
          customerName: 'Nadia',
          customerPhone: '0551234567',
          items: [{ itemId: 'espresso-latte', name: 'Latte', price: 14, quantity: okQty, note: '', imageUrl: '' }],
          total: 14 * okQty,
        },
        'uid_qty_ok',
        'PM-100001',
      );
      assertEqual(canonicalOk.items[0].quantity, okQty, `buildCanonicalOrderPayload keeps ${okQty}`);

      const callableOk = buildCallableCreateOrderPayload({
        idempotencyKey: 'idem_valid_qty_123',
        orderType: 'pickup',
        customerName: 'Nadia',
        customerPhone: '0551234567',
        items: [{ itemId: 'espresso-latte', name: 'Latte', price: 14, quantity: okQty, note: '', imageUrl: '' }],
        total: 14 * okQty,
      });
      assertEqual(callableOk.items[0].quantity, okQty, `buildCallableCreateOrderPayload keeps ${okQty}`);
    }

    for (const badQty of invalidQtys) {
      let canonicalErr: unknown = null;
      try {
        buildCanonicalOrderPayload(
          {
            orderType: 'pickup',
            customerName: 'Nadia',
            customerPhone: '0551234567',
            items: [{ itemId: 'espresso-latte', name: 'Latte', price: 14, quantity: badQty, note: '', imageUrl: '' }],
            total: 14,
          },
          'uid_qty_bad',
          'PM-100001',
        );
      } catch (err) {
        canonicalErr = err;
      }
      assert(
        canonicalErr instanceof OrderRequestError && canonicalErr.reasonCode === 'INVALID_QUANTITY',
        `buildCanonicalOrderPayload rejects ${String(badQty)} with INVALID_QUANTITY`,
      );

      let callableErr: unknown = null;
      try {
        buildCallableCreateOrderPayload({
          idempotencyKey: 'idem_invalid_qty_123',
          orderType: 'pickup',
          customerName: 'Nadia',
          customerPhone: '0551234567',
          items: [{ itemId: 'espresso-latte', name: 'Latte', price: 14, quantity: badQty, note: '', imageUrl: '' }],
          total: 14,
        });
      } catch (err) {
        callableErr = err;
      }
      assert(
        callableErr instanceof OrderRequestError && callableErr.reasonCode === 'INVALID_QUANTITY',
        `buildCallableCreateOrderPayload rejects ${String(badQty)} with INVALID_QUANTITY`,
      );
    }

    // 3. mapOrderRequestSnapshot + authoritativePricing: valid historical snapshots preserved; invalid preserved & rejected downstream
    const catalog = {
      getMenuDoc: () => ({ id: 'espresso-latte', name: 'Latte', price: 14, inStock: true }),
      getCustomizationDoc: () => null,
      coffeeOptions: DEFAULT_COFFEE_OPTIONS,
    };

    const historicalValid = mapOrderRequestSnapshot('req_hist_valid', {
      requestId: 'req_hist_valid',
      requestReference: 'REQ-260101-HIST',
      customerUid: 'uid_hist_1',
      customerName: 'Nadia',
      customerContact: '0551234567',
      orderType: 'pickup',
      currency: 'SAR',
      items: [
        { itemId: 'espresso-latte', name: 'Latte', quantity: 1 },
        { itemId: 'espresso-latte', name: 'Latte', quantity: 50 },
      ],
      status: 'pending_review',
    });
    assertEqual(historicalValid.items[0].quantity, 1, 'Historical valid qty 1 preserved');
    assertEqual(historicalValid.items[1].quantity, 50, 'Historical valid qty 50 preserved');
    const histInspection = inspectOrderRequestVerification(historicalValid, catalog);
    assertEqual(histInspection.canApprove, true, 'Valid historical snapshot passes authoritative inspection');

    for (const badQty of [...invalidQtys, null, '5']) {
      const mapped = mapOrderRequestSnapshot('req_bad_snap', {
        requestId: 'req_bad_snap',
        customerUid: 'uid_bad_snap',
        customerName: 'Nadia',
        customerContact: '0551234567',
        orderType: 'pickup',
        currency: 'SAR',
        items: [{ itemId: 'espresso-latte', quantity: badQty }],
        status: 'pending_review',
      });
      if (typeof badQty === 'number' && !Number.isNaN(badQty)) {
        assertEqual(mapped.items[0].quantity, badQty, `mapOrderRequestSnapshot preserves raw invalid ${String(badQty)}`);
      } else {
        assert(Number.isNaN(mapped.items[0].quantity), `mapOrderRequestSnapshot yields NaN for ${String(badQty)}`);
      }
      const inspection = inspectOrderRequestVerification(mapped, catalog);
      assert(
        !inspection.canApprove && inspection.issues.some((i) => i.code === 'INVALID_QUANTITY'),
        `Authoritative inspection rejects mapped invalid qty ${String(badQty)}`,
      );
    }
  });

  // ==================== REM-03 TESTS ====================

  await runTest('REM-03.1 Order status normalization & terminal status identification handle casing and aliases', () => {
    assertEqual(TERMINAL_ORDER_STATUSES.includes('Completed'), true, 'Completed is terminal');
    assertEqual(TERMINAL_ORDER_STATUSES.includes('Cancelled'), true, 'Cancelled is terminal');
    assertEqual(TERMINAL_ORDER_STATUSES.length, 2, 'Exactly two terminal order statuses');

    assertEqual(normalizeOrderStatus('completed'), 'Completed', 'lowercase completed normalizes');
    assertEqual(normalizeOrderStatus(' COMPLETED '), 'Completed', 'uppercase trimmed COMPLETED normalizes');
    assertEqual(normalizeOrderStatus('done'), 'Completed', 'done alias normalizes to Completed');
    assertEqual(normalizeOrderStatus('cancelled'), 'Cancelled', 'lowercase cancelled normalizes');
    assertEqual(normalizeOrderStatus('canceled'), 'Cancelled', 'US canceled spelling normalizes to Cancelled');
    assertEqual(normalizeOrderStatus('CANCELED'), 'Cancelled', 'uppercase CANCELED normalizes to Cancelled');
    assertEqual(normalizeOrderStatus('ready'), 'Ready', 'lowercase ready normalizes');
    assertEqual(normalizeOrderStatus('in_progress'), 'Preparing', 'in_progress normalizes to Preparing');
    assertEqual(normalizeOrderStatus('pending'), 'Pending', 'lowercase pending normalizes');

    assertEqual(isTerminalOrderStatus('completed'), true, 'completed is terminal');
    assertEqual(isTerminalOrderStatus('CANCELED'), true, 'CANCELED is terminal');
    assertEqual(isTerminalOrderStatus('Pending'), false, 'Pending is not terminal');
    assertEqual(isTerminalOrderStatus('Preparing'), false, 'Preparing is not terminal');
    assertEqual(isTerminalOrderStatus('Ready'), false, 'Ready is not terminal');
  });

  await runTest('REM-03.2 Completed and Cancelled cannot transition back to Pending, Preparing, Ready, or each other', () => {
    const activeTargets: Array<OrderStatus | string> = [
      'Pending',
      'pending',
      'Preparing',
      'in_progress',
      'Ready',
      'ready',
    ];

    for (const terminalFrom of ['Completed', 'completed', 'COMPLETED', 'done']) {
      for (const target of [...activeTargets, 'Cancelled', 'canceled']) {
        assertEqual(
          canTransitionOrderStatus(terminalFrom, target),
          false,
          `Blocked transition ${terminalFrom} -> ${target}`,
        );
      }
      assertEqual(
        canTransitionOrderStatus(terminalFrom, 'Completed'),
        true,
        `Idempotent ${terminalFrom} -> Completed allowed`,
      );
    }

    for (const terminalFrom of ['Cancelled', 'cancelled', 'canceled', 'CANCELED']) {
      for (const target of [...activeTargets, 'Completed', 'completed']) {
        assertEqual(
          canTransitionOrderStatus(terminalFrom, target),
          false,
          `Blocked transition ${terminalFrom} -> ${target}`,
        );
      }
      assertEqual(
        canTransitionOrderStatus(terminalFrom, 'canceled'),
        true,
        `Idempotent ${terminalFrom} -> canceled allowed`,
      );
    }

    // Valid active transitions
    assertEqual(canTransitionOrderStatus('Pending', 'Preparing'), true, 'Pending -> Preparing allowed');
    assertEqual(canTransitionOrderStatus('Preparing', 'Ready'), true, 'Preparing -> Ready allowed');
    assertEqual(canTransitionOrderStatus('Ready', 'Completed'), true, 'Ready -> Completed allowed');
    assertEqual(canTransitionOrderStatus('Pending', 'Cancelled'), true, 'Pending -> Cancelled allowed');
    assertEqual(canTransitionOrderStatus('Ready', 'canceled'), true, 'Ready -> canceled allowed');
  });

  await runTest('REM-03.3 mapOrderSnapshot, UI state reconciliation, labels, and Ready alarm honor terminal locks', () => {
    const mappedCompleted = mapOrderSnapshot('ord_1', { status: 'completed', items: [] });
    assertEqual(mappedCompleted.status, 'Completed', 'mapOrderSnapshot normalizes completed');

    const mappedCanceled = mapOrderSnapshot('ord_2', { status: 'canceled', items: [] });
    assertEqual(mappedCanceled.status, 'Cancelled', 'mapOrderSnapshot normalizes canceled');

    assertEqual(getOrderStatusLabel('completed' as OrderStatus, 'en'), 'Completed', 'EN label normalized');
    assertEqual(getOrderStatusLabel('canceled' as OrderStatus, 'ar'), 'ملغي', 'AR label normalized');

    const completedOrder: Order = {
      id: 'ord_term_1',
      orderNumber: 'PM-100001',
      orderType: 'pickup',
      customerName: 'Nadia',
      customerPhone: '0551234567',
      items: [],
      total: 14,
      status: 'Completed',
    };
    const regressedReady: Order = { ...completedOrder, status: 'Ready' };

    const guardedSingle = reconcileOrderWithTerminalGuard(completedOrder, regressedReady);
    assertEqual(guardedSingle?.status, 'Completed', 'Single order guard blocks Completed -> Ready regression');

    const cancelledOrder: Order = { ...completedOrder, id: 'ord_term_2', status: 'Cancelled' };
    const regressedPending: Order = { ...cancelledOrder, status: 'Pending' };
    const guardedList = reconcileOrderListWithTerminalGuard(
      [completedOrder, cancelledOrder],
      [regressedReady, regressedPending],
    );
    assertEqual(guardedList[0].status, 'Completed', 'List guard blocks Completed -> Ready');
    assertEqual(guardedList[1].status, 'Cancelled', 'List guard blocks Cancelled -> Pending');

    // Ready alarm never rings on terminal orders
    assertEqual(shouldRingOrderReadyAlarm(completedOrder, []), false, 'Alarm suppressed for Completed');
    assertEqual(shouldRingOrderReadyAlarm(cancelledOrder, []), false, 'Alarm suppressed for Cancelled');
    assertEqual(
      shouldRingOrderReadyAlarm({ id: 'ord_ready', status: 'Ready' }, []),
      true,
      'Alarm rings for unstopped Ready order',
    );
    assertEqual(
      shouldRingOrderReadyAlarm({ id: 'ord_ready', status: 'Ready' }, ['ord_ready']),
      false,
      'Alarm respects stopped order ID',
    );
  });

  console.log(`\nStage 04O.14A Summary: ${passed} passed, ${failed} failed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

void main().catch((err) => {
  console.error('Unhandled error in stage04o14a.test.ts:', err);
  process.exit(1);
});
