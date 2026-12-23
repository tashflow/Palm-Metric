import fs from 'node:fs';
import path from 'node:path';
import { buildOrderRequestItemsFromCart } from '../src/components/CheckoutPage';
import { COPY } from '../src/data/i18n';
import {
  DEFAULT_COFFEE_OPTIONS,
  auditCartItemAgainstLiveCatalog,
  evaluateCheckoutVerificationState,
  resolveEffectiveCustomizationConfig,
  resolveQuickAddOutcome,
  shouldShowCustomizationUnavailableWarning,
} from '../src/lib/customization';
import {
  clearCustomizationCache,
  fetchProductCustomizationOnce,
  getCachedProductCustomization,
  subscribeProductCustomization,
  type CustomizationCacheEntry,
} from '../src/lib/customizationSync';
import { buildCustomerOrderRequestPayload } from '../src/lib/firestoreSync';
import type { CartItem, MenuItem, ProductCustomizationConfig } from '../src/types';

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

const V60_ITEM: MenuItem = {
  id: 'v60-ethiopia-hot-cold',
  name: 'Ethiopia Hot / Cold',
  nameEn: 'Ethiopia Hot / Cold',
  nameAr: 'إثيوبيا (حار / بارد)',
  description: '',
  price: 12,
  category: 'V60',
  imageUrl: '',
  inStock: true,
  supportsTemp: true,
};

const FOOD_ITEM: MenuItem = {
  id: 'food-croissant',
  name: 'Butter Croissant',
  nameEn: 'Butter Croissant',
  nameAr: 'كرواسون زبدة',
  description: '',
  price: 11,
  category: 'Food',
  imageUrl: '',
  inStock: true,
  supportsTemp: false,
};

const DISABLED_CONFIG: ProductCustomizationConfig = {
  productId: 'v60-ethiopia-hot-cold',
  enabled: false,
  schemaVersion: 1,
  allowSpecialInstructions: true,
  groups: [
    {
      id: 'milk',
      name: 'Milk Choice',
      nameAr: 'اختيار الحليب',
      type: 'single',
      required: false,
      minSelections: 0,
      maxSelections: 1,
      displayOrder: 0,
      enabled: true,
      options: [
        {
          id: 'regular',
          name: 'Regular Milk',
          nameAr: 'حليب عادي',
          additionalPrice: 0,
          enabled: true,
          displayOrder: 0,
        },
      ],
    },
  ],
};

const REQUIRED_CONFIG: ProductCustomizationConfig = {
  productId: 'v60-ethiopia-hot-cold',
  enabled: true,
  schemaVersion: 1,
  allowSpecialInstructions: true,
  groups: [
    {
      id: 'brew-style',
      name: 'Brew Style',
      nameAr: 'أسلوب التحضير',
      type: 'single',
      required: true,
      minSelections: 1,
      maxSelections: 1,
      displayOrder: 0,
      enabled: true,
      options: [
        {
          id: 'balanced',
          name: 'Balanced',
          nameAr: 'متوازن',
          additionalPrice: 0,
          enabled: true,
          isDefault: true,
          displayOrder: 0,
        },
        {
          id: 'fruity',
          name: 'Fruity',
          nameAr: 'فاكهي',
          additionalPrice: 2,
          enabled: true,
          displayOrder: 1,
        },
      ],
    },
  ],
};

function permissionDeniedError(): Error {
  const err = new Error('Missing or insufficient permissions.') as Error & { code?: string };
  err.code = 'permission-denied';
  return err;
}

async function main(): Promise<void> {
  console.log('Running Palm Metric Stage 04O.7 Customer QA Remediation Regression Suite...');

  await runTest('1. Missing configuration activates legacy-milk only when eligibility conditions are satisfied', () => {
    const eligible = resolveEffectiveCustomizationConfig(
      V60_ITEM,
      null,
      false,
      DEFAULT_COFFEE_OPTIONS,
      'none',
    );
    assert(eligible !== null && eligible.groups[0]?.id === 'legacy-milk', 'Eligible drink gets legacy-milk on status=none');
    assertEqual(eligible?.groups[0]?.options[1]?.additionalPrice, 3, 'Coconut milk defaults to +3 SAR');

    const ineligibleCategory = resolveEffectiveCustomizationConfig(
      FOOD_ITEM,
      null,
      false,
      DEFAULT_COFFEE_OPTIONS,
      'none',
    );
    assertEqual(ineligibleCategory, null, 'Non-milk category does not get legacy-milk on status=none');

    const milkDisabledGlobally = resolveEffectiveCustomizationConfig(
      V60_ITEM,
      null,
      false,
      { ...DEFAULT_COFFEE_OPTIONS, milkSelectionEnabled: false },
      'none',
    );
    assertEqual(milkDisabledGlobally, null, 'Disabled milkSelectionEnabled suppresses legacy-milk on status=none');

    const explicitOptIn = resolveEffectiveCustomizationConfig(
      { ...FOOD_ITEM, allowMilkOption: true, coconutMilkPrice: 5 },
      null,
      false,
      DEFAULT_COFFEE_OPTIONS,
      'none',
    );
    assertEqual(explicitOptIn?.groups[0]?.id, 'legacy-milk', 'Explicit allowMilkOption=true activates legacy-milk');
    assertEqual(explicitOptIn?.groups[0]?.options[1]?.additionalPrice, 5, 'Per-item coconutMilkPrice overrides global price');
  });

  await runTest('2. Disabled configuration (enabled: false) does not activate legacy-milk', () => {
    const resolved = resolveEffectiveCustomizationConfig(
      V60_ITEM,
      DISABLED_CONFIG,
      true,
      DEFAULT_COFFEE_OPTIONS,
      'ready',
    );
    assert(resolved !== null && resolved.enabled === false, 'Returns explicit disabled doc');
    assert(
      resolved?.groups[0]?.id !== 'legacy-milk',
      'Does not fall back to legacy-milk when document exists with enabled=false',
    );
  });

  await runTest('3. Unavailable configuration (permission-denied) does NOT activate legacy-milk', async () => {
    clearCustomizationCache();

    const fetched = await fetchProductCustomizationOnce(V60_ITEM.id, {
      getDoc: async () => {
        throw permissionDeniedError();
      },
    });
    assertEqual(fetched.status, 'unavailable', 'fetchProductCustomizationOnce returns status=unavailable on permission-denied');
    assertEqual(fetched.config, null, 'No synthetic config returned on permission-denied');

    const listenerEntries: CustomizationCacheEntry[] = [];
    const unsub = subscribeProductCustomization(
      V60_ITEM.id,
      (entry) => {
        listenerEntries.push(entry);
      },
      {
        onSnapshot: (_id, _onNext, onError) => {
          onError(permissionDeniedError());
          return () => {};
        },
      },
    );
    unsub();

    const listenerEntry = listenerEntries.at(-1) ?? null;
    assertEqual(listenerEntry?.status, 'unavailable', 'Listener emits status=unavailable on uncached permission-denied');
    assertEqual(listenerEntry?.config, null, 'Listener emits null config when uncached');

    const effective = resolveEffectiveCustomizationConfig(
      V60_ITEM,
      listenerEntry?.config ?? null,
      false,
      DEFAULT_COFFEE_OPTIONS,
      listenerEntry?.status,
    );
    assertEqual(effective, null, 'Unavailable configuration must NEVER synthesize legacy-milk');

    const loadingEffective = resolveEffectiveCustomizationConfig(
      V60_ITEM,
      null,
      false,
      DEFAULT_COFFEE_OPTIONS,
      'loading',
    );
    assertEqual(loadingEffective, null, 'Loading configuration must not prematurely synthesize legacy-milk');
  });

  await runTest('4. Unavailable configuration displays the appropriate warning without hiding it', () => {
    assertEqual(shouldShowCustomizationUnavailableWarning('unavailable'), true, 'Shows unavailable warning for status=unavailable');
    assertEqual(shouldShowCustomizationUnavailableWarning('none'), false, 'Does not show unavailable warning for missing doc');
    assertEqual(shouldShowCustomizationUnavailableWarning('ready'), false, 'Does not show unavailable warning for ready doc');
    assertEqual(shouldShowCustomizationUnavailableWarning('loading'), false, 'Does not show unavailable warning while loading');

    const modalSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/MenuItemModal.tsx'),
      'utf8',
    );
    assert(
      modalSource.includes('shouldShowCustomizationUnavailableWarning(configStatus)'),
      'MenuItemModal uses shouldShowCustomizationUnavailableWarning(configStatus)',
    );
    assert(
      !modalSource.includes("configStatus === 'unavailable' && !hasCustomizations"),
      'MenuItemModal no longer hides unavailable warning behind !hasCustomizations',
    );
  });

  await runTest('5. Valid cached configuration remains usable within TTL and during transient listener error', async () => {
    clearCustomizationCache();
    let clock = 1_000_000;
    let docCalls = 0;

    const first = await fetchProductCustomizationOnce(V60_ITEM.id, {
      nowMs: () => clock,
      getDoc: async () => {
        docCalls += 1;
        return {
          exists: () => true,
          data: () => ({
            productId: V60_ITEM.id,
            enabled: true,
            schemaVersion: 1,
            groups: REQUIRED_CONFIG.groups,
          }),
        };
      },
    });
    assertEqual(first.status, 'ready', 'Initial fetch caches ready config');
    assertEqual(docCalls, 1, 'Initial fetch hits adapter once');

    // Within 60s TTL -> uses valid cache even if backend later denies
    clock += 30_000;
    const cachedHit = await fetchProductCustomizationOnce(V60_ITEM.id, {
      nowMs: () => clock,
      getDoc: async () => {
        throw permissionDeniedError();
      },
    });
    assertEqual(cachedHit.status, 'ready', 'Valid cached config within 60s TTL remains usable');
    assertEqual(cachedHit.config?.groups[0]?.id, 'brew-style', 'Preserves cached groups');
    assertEqual(docCalls, 1, 'Did not re-hit getDoc within 60s cache window');

    // Listener error while valid cache exists -> preserves cached ready config
    const subEntries: CustomizationCacheEntry[] = [];
    const unsub = subscribeProductCustomization(
      V60_ITEM.id,
      (entry) => {
        subEntries.push(entry);
      },
      {
        nowMs: () => clock,
        onSnapshot: (_id, _onNext, onError) => {
          onError(permissionDeniedError());
          return () => {};
        },
      },
    );
    unsub();
    const subEntry = subEntries.at(-1) ?? null;
    assertEqual(subEntry?.status, 'ready', 'Listener error preserves valid cached config');
    assertEqual(subEntry?.config?.groups[0]?.id, 'brew-style', 'Preserved cached group ID');

    // Beyond 60s TTL -> expired cache re-fetches and fails closed on permission-denied
    clock += 61_000;
    const expiredFail = await fetchProductCustomizationOnce(V60_ITEM.id, {
      nowMs: () => clock,
      getDoc: async () => {
        throw permissionDeniedError();
      },
    });
    assertEqual(expiredFail.status, 'unavailable', 'Expired cache fails closed when backend returns permission-denied');
    assert(getCachedProductCustomization(V60_ITEM.id)?.status === 'ready', 'Error does not overwrite memory cache with unavailable');
  });

  await runTest('6. Quick-add does not add item when configuration is unavailable', async () => {
    clearCustomizationCache();
    const cart: CartItem[] = [];
    const notifications: string[] = [];

    const entry = await fetchProductCustomizationOnce(V60_ITEM.id, {
      getDoc: async () => {
        throw permissionDeniedError();
      },
    });
    const outcome = resolveQuickAddOutcome(entry);
    assertEqual(outcome, 'blocked_unavailable', 'Quick-add outcome must be blocked_unavailable on permission-denied');

    if (outcome === 'blocked_unavailable') {
      notifications.push(COPY.en.quickAddConfigUnavailable);
    } else if (outcome === 'add') {
      cart.push({
        cartKey: V60_ITEM.id,
        itemId: V60_ITEM.id,
        name: V60_ITEM.name,
        price: V60_ITEM.price,
        imageUrl: '',
        quantity: 1,
        note: '',
      });
    }

    assertEqual(cart.length, 0, 'Cart remains empty when quick-add config is unavailable');
    assertEqual(notifications[0], COPY.en.quickAddConfigUnavailable, 'Displays localized unavailable/retry message');

    const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    assert(
      appSource.includes('resolveQuickAddOutcome(fetched)') &&
        appSource.includes("outcome === 'blocked_unavailable'") &&
        appSource.includes('quickAddConfigUnavailable'),
      'App.tsx handleQuickAdd uses resolveQuickAddOutcome and blocks unavailable quick-add',
    );
  });

  await runTest('7. Quick-add preserves legitimate missing-doc, disabled-doc, and required-group behavior', async () => {
    clearCustomizationCache();

    const missingEntry = await fetchProductCustomizationOnce('espresso-flat-white', {
      getDoc: async () => ({ exists: () => false, data: () => ({}) }),
    });
    assertEqual(missingEntry.status, 'none', 'Missing doc returns status=none');
    assertEqual(resolveQuickAddOutcome(missingEntry), 'add', 'Missing doc preserves quick-add direct add');

    const disabledEntry = await fetchProductCustomizationOnce('espresso-cappuccino', {
      getDoc: async () => ({
        exists: () => true,
        data: () => ({ ...DISABLED_CONFIG, productId: 'espresso-cappuccino' }),
      }),
    });
    assertEqual(disabledEntry.status, 'ready', 'Disabled doc returns status=ready');
    assertEqual(resolveQuickAddOutcome(disabledEntry), 'add', 'Disabled doc preserves direct add');

    const requiredEntry = await fetchProductCustomizationOnce(V60_ITEM.id, {
      getDoc: async () => ({
        exists: () => true,
        data: () => REQUIRED_CONFIG as unknown as Record<string, unknown>,
      }),
    });
    assertEqual(resolveQuickAddOutcome(requiredEntry), 'open_modal', 'Active required group opens MenuItemModal');
  });

  await runTest('8. Checkout blocks submission when required live configuration is unavailable and preserves missing/disabled behavior', () => {
    const menuLookup = new Map<string, MenuItem>([[V60_ITEM.id, V60_ITEM]]);
    const baseCartItem: CartItem = {
      cartKey: 'v60::base',
      itemId: V60_ITEM.id,
      name: V60_ITEM.name,
      price: V60_ITEM.price,
      imageUrl: '',
      quantity: 1,
      note: '',
    };
    const legacyMilkCartItem: CartItem = {
      cartKey: 'v60::coconut',
      itemId: V60_ITEM.id,
      name: V60_ITEM.name,
      price: 15,
      basePrice: 12,
      customizationTotal: 3,
      customizations: [
        {
          groupId: 'legacy-milk',
          groupName: 'Milk Selection',
          groupNameAr: 'اختيار الحليب',
          optionId: 'coconut',
          optionName: 'Coconut Milk',
          optionNameAr: 'حليب جوز الهند',
          additionalPrice: 3,
        },
      ],
      imageUrl: '',
      quantity: 1,
      note: '',
    };

    // (a) Unavailable config with customizations -> must NOT skip because configLoaded=false
    const unavailWithSel = auditCartItemAgainstLiveCatalog(
      legacyMilkCartItem,
      V60_ITEM,
      null,
      false,
      DEFAULT_COFFEE_OPTIONS,
      'unavailable',
    );
    assertEqual(unavailWithSel.status, 'review_required', 'Blocks item with selections when config is unavailable');
    assertEqual(unavailWithSel.reasons[0]?.code, 'config_unavailable', 'Emits config_unavailable reason');

    // (b) Unavailable config even with configLoaded=false and no 6th arg -> must NOT silently skip
    const legacyCallFalse = auditCartItemAgainstLiveCatalog(
      legacyMilkCartItem,
      V60_ITEM,
      null,
      false,
    );
    assertEqual(legacyCallFalse.status, 'review_required', 'configLoaded=false alone fails closed');
    assertEqual(legacyCallFalse.reasons[0]?.code, 'config_unavailable', 'Emits config_unavailable when configLoaded=false');

    // (c) Unavailable config on base item (no selections) -> blocks because live required rules cannot be verified
    const unavailSummary = evaluateCheckoutVerificationState(
      [baseCartItem],
      menuLookup,
      { [V60_ITEM.id]: { config: null, status: 'unavailable' } },
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(unavailSummary.hasBlockingReview, true, 'Checkout summary flags blocking review when config is unavailable');
    assertEqual(
      unavailSummary.blockedReasonKey,
      'cartReviewConfigUnavailableSubmitBlocked',
      'Uses localized unavailable submit blocked message',
    );

    // (d) Genuinely missing doc (status: 'none') preserves legacy-milk and base-item behavior
    const missingSummaryWithMilk = evaluateCheckoutVerificationState(
      [legacyMilkCartItem],
      menuLookup,
      { [V60_ITEM.id]: { config: null, status: 'none' } },
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(missingSummaryWithMilk.hasBlockingReview, false, 'Missing doc allows valid legacy-milk cart item');
    assertEqual(missingSummaryWithMilk.blockedReasonKey, null, 'Missing doc allows checkout submission');

    // (e) Explicitly disabled doc (enabled: false) preserves config_disabled for selections & ok for base item
    const disabledSummaryWithMilk = evaluateCheckoutVerificationState(
      [legacyMilkCartItem],
      menuLookup,
      { [V60_ITEM.id]: { config: DISABLED_CONFIG, status: 'ready' } },
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(disabledSummaryWithMilk.hasBlockingReview, true, 'Disabled doc blocks cart item that had selections');
    assertEqual(
      disabledSummaryWithMilk.auditMap.get(legacyMilkCartItem.cartKey)?.reasons[0]?.code,
      'config_disabled',
      'Emits config_disabled when store disables customizations',
    );

    const disabledSummaryBase = evaluateCheckoutVerificationState(
      [baseCartItem],
      menuLookup,
      { [V60_ITEM.id]: { config: DISABLED_CONFIG, status: 'ready' } },
      DEFAULT_COFFEE_OPTIONS,
    );
    assertEqual(disabledSummaryBase.hasBlockingReview, false, 'Disabled doc allows base item without selections');
  });

  await runTest('9. Checkout does not clear the cart after a blocked submission', () => {
    const menuLookup = new Map<string, MenuItem>([[V60_ITEM.id, V60_ITEM]]);
    let cart: CartItem[] = [
      {
        cartKey: 'v60::base',
        itemId: V60_ITEM.id,
        name: V60_ITEM.name,
        price: V60_ITEM.price,
        imageUrl: '',
        quantity: 2,
        note: 'No sugar',
      },
    ];
    let cleared = false;
    let formError: string | null = null;

    const summary = evaluateCheckoutVerificationState(
      cart,
      menuLookup,
      { [V60_ITEM.id]: { config: null, status: 'unavailable' } },
      DEFAULT_COFFEE_OPTIONS,
    );
    if (summary.blockedReasonKey) {
      formError = COPY.ar[summary.blockedReasonKey];
    } else {
      cart = [];
      cleared = true;
    }

    assertEqual(cleared, false, 'Cart clear callback is not invoked on blocked submission');
    assertEqual(cart.length, 1, 'Cart item remains intact');
    assertEqual(cart[0].quantity, 2, 'Cart quantity preserved');
    assertEqual(formError, COPY.ar.cartReviewConfigUnavailableSubmitBlocked, 'Arabic blocked message shown');

    const checkoutSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/CheckoutPage.tsx'),
      'utf8',
    );
    const guardIdx = checkoutSource.indexOf('if (checkoutVerification.blockedReasonKey)');
    const clearIdx = checkoutSource.indexOf('onClearCart();');
    assert(guardIdx > 0 && clearIdx > guardIdx, 'CheckoutPage blocks submission before onClearCart()');
  });

  await runTest('10. Existing selectedSizeId, milkOption, selectedCustomizations, specialInstructions, and orderNote contract preserved', () => {
    const cart: CartItem[] = [
      {
        cartKey: 'cotd-small::hot',
        itemId: 'cotd-small',
        name: 'Coffee of the Day – Small',
        nameAr: 'قهوة اليوم – صغير',
        price: 9,
        basePrice: 6,
        customizationTotal: 3,
        customizations: [
          {
            groupId: 'legacy-milk',
            groupName: 'Milk Selection',
            groupNameAr: 'اختيار الحليب',
            optionId: 'coconut',
            optionName: 'Coconut Milk',
            optionNameAr: 'حليب جوز الهند',
            additionalPrice: 3,
          },
          {
            groupId: 'brew-style',
            groupName: 'Brew Style',
            optionId: 'fruity',
            optionName: 'Fruity',
            additionalPrice: 2,
          },
        ],
        imageUrl: '',
        quantity: 2,
        note: 'Extra hot cup',
        temp: 'hot',
      },
      {
        cartKey: 'cotd-large::cold',
        itemId: 'cotd-large',
        name: 'Coffee of the Day – Large',
        nameAr: 'قهوة اليوم – كبير',
        price: 8,
        imageUrl: '',
        quantity: 1,
        note: 'Light ice',
        temp: 'cold',
      },
    ];

    const requestItems = buildOrderRequestItemsFromCart(cart);
    const payload = buildCustomerOrderRequestPayload(
      {
        orderType: 'pickup',
        customerName: 'Noura',
        customerPhone: '0551234567',
        orderNote: 'Call on arrival',
        items: requestItems,
        lang: 'en',
      },
      'cust_uid_04o7',
      'req_stage04o7_001',
    );

    assertEqual(payload.orderType, 'pickup', 'Pickup-only preserved');
    assertEqual(payload.currency, 'SAR', 'SAR currency preserved');
    assertEqual(payload.orderNote, 'Call on arrival', 'Top-level orderNote preserved');
    assertEqual(payload.notes, 'Call on arrival', 'Top-level notes mirrors orderNote for Admin payloadHash parity');

    assertEqual(payload.items[0].selectedSizeId, 'small', 'cotd-small infers selectedSizeId=small');
    assertEqual(
      payload.items[0].milkOption,
      undefined,
      'legacy-milk in selectedCustomizations omits duplicate milkOption',
    );
    assertEqual(payload.items[0].specialInstructions, 'Extra hot cup', 'Per-item specialInstructions preserved');
    assertEqual(
      JSON.stringify(payload.items[0].selectedCustomizations),
      JSON.stringify([
        { groupId: 'legacy-milk', optionId: 'coconut' },
        { groupId: 'brew-style', optionId: 'fruity' },
      ]),
      'selectedCustomizations stripped to canonical {groupId, optionId}',
    );
    assertEqual(payload.items[1].selectedSizeId, 'large', 'cotd-large infers selectedSizeId=large');
    assertEqual(payload.items[1].specialInstructions, 'Light ice', 'Second item specialInstructions preserved');

    const legacyOnlyPayload = buildCustomerOrderRequestPayload(
      {
        orderType: 'pickup',
        customerName: 'Noura',
        customerPhone: '0551234567',
        items: [{ itemId: 'cotd-small', quantity: 1, milkOption: 'coconut' }],
        lang: 'en',
      },
      'cust_uid_04o7',
      'req_stage04o7_002',
    );
    assertEqual(
      legacyOnlyPayload.items[0].milkOption,
      'coconut',
      'Legacy item without selectedCustomizations preserves milkOption=coconut',
    );
  });

  await runTest('11. Arabic and English customer-facing messages remain available without exposing raw Firestore internals', () => {
    const enKeys = Object.keys(COPY.en) as Array<keyof typeof COPY.en>;
    for (const key of enKeys) {
      assert(typeof COPY.en[key] === 'string' && COPY.en[key].trim().length > 0, `EN key non-empty: ${key}`);
      assert(typeof COPY.ar[key] === 'string' && COPY.ar[key].trim().length > 0, `AR key non-empty: ${key}`);
    }

    const stage04O7Keys: Array<keyof typeof COPY.en> = [
      'customizationUnavailableNotice',
      'quickAddConfigUnavailable',
      'cartReviewConfigUnavailable',
      'cartReviewConfigUnavailableSubmitBlocked',
      'cartReviewRetryBtn',
    ];
    for (const key of stage04O7Keys) {
      for (const locale of ['ar', 'en'] as const) {
        const msg = COPY[locale][key];
        assert(!/permission-denied|firestore|Missing or insufficient permissions/i.test(msg), `${locale}.${key} does not leak raw Firestore internals`);
      }
    }
  });

  console.log(`\nStage 04O.7 Test Summary: ${passed} passed, ${failed} failed.`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Unhandled error in stage04o7.test.ts:', err);
  process.exit(1);
});
