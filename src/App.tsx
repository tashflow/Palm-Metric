import { useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { BellOff, BellRing, AlertCircle, Check } from 'lucide-react';
import { AccountPage } from './components/AccountPage';
import { AdminOrderRequestsPage } from './components/AdminOrderRequestsPage';
import { CheckoutPage } from './components/CheckoutPage';
import { FloatingCartBar } from './components/FloatingCartBar';
import { MapsApiWrapper } from './components/GoogleMapsLocation';
import { Header } from './components/Header';
import { InfoPage } from './components/InfoPage';
import { MenuItemModal, type AddToCartCustomizationPayload } from './components/MenuItemModal';
import { MenuPage } from './components/MenuPage';
import { OrderTrackerPage } from './components/OrderTrackerPage';
import { COPY } from './data/i18n';
import { motion } from 'motion/react';
import { firebaseUserToAdminActor, isVerifiedAdminActor } from './lib/adminAuth';
import {
  migrateAndValidateLegacyCart,
  planCartAddItem,
  planCartUpdateQty,
  planReorderCart,
  type CartValidationIssue,
} from './lib/cart';
import {
  MAX_CART_LINE_ITEMS,
  MAX_ITEM_CUSTOMIZATIONS_CAP,
  MAX_ITEM_QUANTITY_CAP,
  MAX_LINE_NOTE_LENGTH,
  resolveQuickAddOutcome,
} from './lib/customization';
import { fetchProductCustomizationOnce } from './lib/customizationSync';
import {
  activeProjectId,
  auth,
  db,
  ensureGuestFirebaseSession,
  signInWithGoogle,
} from './lib/firebase';
import { getItemTitle, roundCurrency } from './lib/format';
import {
  seedPalmMetricMenuForAdmin,
  subscribeBillboards,
  subscribeMenu,
  subscribeOrder,
  subscribeOrderRequest,
  subscribeStoreSettings,
} from './lib/firestoreSync';
import {
  reconcileOrderWithTerminalGuard,
  shouldRingOrderReadyAlarm,
} from './lib/orderStatus';
import {
  startOrderReadyAlarm,
  stopOrderReadyAlarm,
  unlockOrderAlarmAudio,
} from './lib/readyAlarm';
import type {
  Billboard,
  CartItem,
  GeoLocation,
  Language,
  MenuItem,
  Order,
  OrderLineItem,
  OrderRequest,
  PageView,
  StoreSettings,
  TempChoice,
  TrackedOrderMeta,
  UserAccount,
} from './types';

const CART_KEY = 'palm_metric_cart_v2';
const ACCOUNTS_KEY = 'palm_metric_accounts_v1';
const SESSION_KEY = 'palm_metric_session_v1';
const LANG_KEY = 'palm_metric_lang_v1';
const ORDERS_KEY = 'palm_metric_orders_v1';

export default function App() {
  const [lang, setLang] = useState<Language>(() => {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      return saved === 'en' ? 'en' : 'ar';
    } catch {
      return 'ar';
    }
  });

  const [pendingReturnOrderId] = useState<string | null>(() => {
    try {
      const id = sessionStorage.getItem('palm_metric_return_track');
      if (id) {
        sessionStorage.removeItem('palm_metric_return_track');
        return id;
      }
    } catch {
      // ignore storage failures
    }
    return null;
  });

  const [view, setView] = useState<PageView>(() => (pendingReturnOrderId ? 'track' : 'menu'));

  const [billboards, setBillboards] = useState<Billboard[]>([]);
  const [billboardsLoading, setBillboardsLoading] = useState(true);
  const [menuItems, setMenuItems] = useState<MenuItem[]>([]);
  const [menuLoading, setMenuLoading] = useState(true);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [storeSettings, setStoreSettings] = useState<StoreSettings>({ storeOpen: true });

  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastTone, setToastTone] = useState<'success' | 'error'>('success');

  const [currentFirebaseUser, setCurrentFirebaseUser] = useState<User | null>(null);
  const [isAdminDocPresent, setIsAdminDocPresent] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState(false);

  const [cart, setCart] = useState<CartItem[]>(() => {
    try {
      const saved = localStorage.getItem(CART_KEY);
      return saved ? migrateAndValidateLegacyCart(JSON.parse(saved) as CartItem[]).items : [];
    } catch {
      return [];
    }
  });

  const [accounts, setAccounts] = useState<UserAccount[]>(() => {
    try {
      const saved = localStorage.getItem(ACCOUNTS_KEY);
      return saved ? (JSON.parse(saved) as UserAccount[]) : [];
    } catch {
      return [];
    }
  });

  const [currentUserId, setCurrentUserId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(SESSION_KEY);
    } catch {
      return null;
    }
  });

  const [trackedOrders, setTrackedOrders] = useState<TrackedOrderMeta[]>(() => {
    try {
      const saved = localStorage.getItem(ORDERS_KEY);
      return saved ? (JSON.parse(saved) as TrackedOrderMeta[]) : [];
    } catch {
      return [];
    }
  });

  const [activeOrderId, setActiveOrderId] = useState<string | null>(() => {
    try {
      const saved = localStorage.getItem(ORDERS_KEY);
      const parsed = saved ? (JSON.parse(saved) as TrackedOrderMeta[]) : [];
      return parsed[0]?.id ?? null;
    } catch {
      return null;
    }
  });
  const [activeLiveOrder, setActiveLiveOrder] = useState<Order | null>(null);
  const [stoppedAlarmOrderIds, setStoppedAlarmOrderIds] = useState<string[]>([]);
  const [justPlacedOrderId, setJustPlacedOrderId] = useState<string | null>(
    () => pendingReturnOrderId,
  );

  const currentUser = useMemo(
    () => accounts.find((acc) => acc.id === currentUserId) ?? null,
    [accounts, currentUserId],
  );

  const guestAuthAttemptedRef = useRef(false);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (user) => {
      setCurrentFirebaseUser(user);
      if (!user && !guestAuthAttemptedRef.current) {
        guestAuthAttemptedRef.current = true;
        void ensureGuestFirebaseSession();
      }
    });
    return () => unsubAuth();
  }, []);

  useEffect(() => {
    let active = true;
    if (!currentFirebaseUser || currentFirebaseUser.isAnonymous || !currentFirebaseUser.emailVerified) {
      setIsAdminDocPresent(false);
      return;
    }
    void getDoc(doc(db, 'admins', currentFirebaseUser.uid))
      .then((snap) => {
        if (active) setIsAdminDocPresent(snap.exists());
      })
      .catch(() => {
        if (active) setIsAdminDocPresent(false);
      });
    return () => {
      active = false;
    };
  }, [currentFirebaseUser]);

  useEffect(() => {
    const handleQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
  }, []);

  useEffect(() => {
    const handleUnlock = () => {
      void unlockOrderAlarmAudio();
    };
    window.addEventListener('pointerdown', handleUnlock, { passive: true });
    window.addEventListener('keydown', handleUnlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', handleUnlock);
      window.removeEventListener('keydown', handleUnlock);
      stopOrderReadyAlarm();
    };
  }, []);

  useEffect(() => {
    const activeMeta = trackedOrders.find((o) => o.id === activeOrderId);
    const isRequestTarget = Boolean(
      activeOrderId &&
        (activeOrderId.startsWith('req_') || activeMeta?.kind === 'request'),
    );
    if (!activeOrderId || !currentFirebaseUser || activeOrderId.startsWith('wa-')) {
      setActiveLiveOrder(null);
      return;
    }

    if (isRequestTarget) {
      setActiveLiveOrder(null);
      const unsubReq = subscribeOrderRequest(
        activeOrderId,
        (liveReq) => {
          if (
            liveReq &&
            liveReq.status === 'order_created' &&
            liveReq.approvedOrderId &&
            liveReq.approvedOrderId !== activeOrderId
          ) {
            setActiveOrderId(liveReq.approvedOrderId);
          }
        },
        () => {
          // tracker handles lookup error display
        },
      );
      return () => unsubReq();
    }

    const unsub = subscribeOrder(
      activeOrderId,
      (liveOrder) => {
        setActiveLiveOrder((prev) => reconcileOrderWithTerminalGuard(prev, liveOrder));
      },
      () => {
        // tracker handles lookup error display
      },
    );
    return () => unsub();
  }, [activeOrderId, currentFirebaseUser, trackedOrders]);

  const isAlarmRinging = shouldRingOrderReadyAlarm(activeLiveOrder, stoppedAlarmOrderIds);

  useEffect(() => {
    if (isAlarmRinging) {
      startOrderReadyAlarm();
    } else {
      stopOrderReadyAlarm();
    }
  }, [isAlarmRinging]);

  const handleStopAlarm = () => {
    stopOrderReadyAlarm();
    if (activeLiveOrder?.id) {
      setStoppedAlarmOrderIds((prev) =>
        prev.includes(activeLiveOrder.id) ? prev : [...prev, activeLiveOrder.id],
      );
    }
  };

  useEffect(() => {
    const unsubBillboards = subscribeBillboards(
      (data) => {
        setBillboards(data);
        setBillboardsLoading(false);
      },
      () => {
        setBillboardsLoading(false);
      },
    );

    const unsubMenu = subscribeMenu(
      (data) => {
        setMenuItems(data);
        setMenuLoading(false);
        setMenuError(null);
      },
      (err) => {
        const isPermDenied = err.message.includes('Missing or insufficient permissions');
        if (isPermDenied) {
          setMenuError(
            lang === 'ar'
              ? `صلاحيات Firestore في مشروع ${activeProjectId} تمنع قراءة القائمة والعروض حالياً. يرجى السماح بالقراءة لمجموعتي menu و billboards من لوحة Firebase.`
              : `Firestore permissions in project ${activeProjectId} currently block reading menu and billboards. Publish read access for menu and billboards in Firebase Console Rules.`,
          );
        } else {
          setMenuError(err.message);
        }
        setMenuLoading(false);
      },
    );

    const unsubSettings = subscribeStoreSettings((nextSettings) => {
      setStoreSettings(nextSettings);
    });

    return () => {
      unsubBillboards();
      unsubMenu();
      unsubSettings();
    };
  }, [currentFirebaseUser?.uid, lang]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // ignore storage failures
    }
  }, [lang]);

  useEffect(() => {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      // ignore storage failures
    }
  }, [cart]);

  useEffect(() => {
    try {
      localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
    } catch {
      // ignore storage failures
    }
  }, [accounts]);

  useEffect(() => {
    try {
      if (currentUserId) localStorage.setItem(SESSION_KEY, currentUserId);
      else localStorage.removeItem(SESSION_KEY);
    } catch {
      // ignore storage failures
    }
  }, [currentUserId]);

  useEffect(() => {
    try {
      localStorage.setItem(ORDERS_KEY, JSON.stringify(trackedOrders));
    } catch {
      // ignore storage failures
    }
  }, [trackedOrders]);

  useEffect(() => {
    if (!toastMessage) return;
    const timer = window.setTimeout(() => setToastMessage(null), 2400);
    return () => window.clearTimeout(timer);
  }, [toastMessage]);

  const navigate = (nextView: PageView) => {
    setView(nextView);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const showCartValidationError = (
    issue: CartValidationIssue,
    mode: 'cart' | 'reorder' = 'cart',
  ) => {
    const t = COPY[lang];
    setToastTone('error');
    if (mode === 'reorder') {
      switch (issue.code) {
        case 'EMPTY_ITEMS':
        case 'INVALID_ITEM_ID':
          setToastMessage(t.reorderEmptyError);
          return;
        case 'MAX_ITEMS_EXCEEDED':
          setToastMessage(t.reorderMaxItemsError);
          return;
        case 'MAX_CUSTOMIZATIONS_EXCEEDED':
          setToastMessage(t.reorderMaxCustomizationsError);
          return;
        case 'SPECIAL_INSTRUCTIONS_TOO_LONG':
          setToastMessage(
            t.reorderNoteTooLongError.replace('{max}', String(issue.maxAllowed ?? MAX_LINE_NOTE_LENGTH)),
          );
          return;
        case 'ITEM_UNAVAILABLE':
        case 'INSUFFICIENT_STOCK':
          setToastMessage(
            t.reorderUnavailableError.replace('{max}', String(issue.maxAllowed ?? 0)),
          );
          return;
        case 'INVALID_QUANTITY':
        case 'MAX_QUANTITY_EXCEEDED':
          setToastMessage(t.reorderMaxQtyError);
          return;
      }
    }

    switch (issue.code) {
      case 'MAX_ITEMS_EXCEEDED':
        setToastMessage(t.maxCartLinesToast.replace('{max}', String(MAX_CART_LINE_ITEMS)));
        return;
      case 'MAX_CUSTOMIZATIONS_EXCEEDED':
        setToastMessage(
          t.cartReviewMaxCustomizations.replace('{max}', String(MAX_ITEM_CUSTOMIZATIONS_CAP)),
        );
        return;
      case 'SPECIAL_INSTRUCTIONS_TOO_LONG':
        setToastMessage(
          t.cartReviewSpecialInstructionsTooLong.replace('{max}', String(MAX_LINE_NOTE_LENGTH)),
        );
        return;
      case 'INSUFFICIENT_STOCK':
      case 'ITEM_UNAVAILABLE':
        setToastMessage(
          t.stockLimitToast.replace('{max}', String(issue.maxAllowed ?? MAX_ITEM_QUANTITY_CAP)),
        );
        return;
      case 'INVALID_ITEM_ID':
        setToastMessage(t.errInvalidItem);
        return;
      case 'INVALID_QUANTITY':
      case 'MAX_QUANTITY_EXCEEDED':
        setToastMessage(t.errInvalidQuantity);
        return;
      case 'EMPTY_ITEMS':
        setToastMessage(t.errEmptyCart);
        return;
    }
  };

  const addToCart = (
    item: MenuItem,
    quantity: number,
    note: string,
    temp?: TempChoice,
    customizationPayload?: AddToCartCustomizationPayload,
  ) => {
    const liveItem = menuItems.find((m) => m.id === item.id) ?? item;
    if (!liveItem.inStock) {
      showCartValidationError({ code: 'ITEM_UNAVAILABLE', itemId: liveItem.id, maxAllowed: 0 });
      return;
    }

    const result = planCartAddItem({
      cart,
      item,
      liveItem,
      quantity,
      note,
      temp,
      customizationPayload,
    });
    if (!result.ok) {
      showCartValidationError(result.error);
      return;
    }

    setCart(result.cart);
    setToastTone('success');
    setToastMessage(`${quantity}x ${getItemTitle(liveItem, lang)}`);
  };

  const handleQuickAdd = async (item: MenuItem, temp?: TempChoice) => {
    const liveItem = menuItems.find((m) => m.id === item.id) ?? item;
    if (!liveItem.inStock) return;

    const fetched = await fetchProductCustomizationOnce(item.id);
    const outcome = resolveQuickAddOutcome(fetched);

    if (outcome === 'blocked_unavailable') {
      setToastTone('error');
      setToastMessage(COPY[lang].quickAddConfigUnavailable);
      return;
    }

    if (outcome === 'open_modal') {
      setSelectedItem(liveItem);
      return;
    }

    addToCart(liveItem, 1, '', temp);
  };

  const handleUpdateQty = (cartKey: string, delta: number) => {
    const result = planCartUpdateQty({
      cart,
      cartKey,
      delta,
      menuItems,
    });
    if (!result.ok) {
      showCartValidationError(result.error);
      return;
    }
    setCart(result.cart);
  };

  const handleUpdateNote = (cartKey: string, note: string) => {
    setCart((prev) => prev.map((c) => (c.cartKey === cartKey ? { ...c, note } : c)));
  };

  const handleRefreshCartItemPrice = (
    cartKey: string,
    newUnitPrice: number,
    newBasePrice?: number,
  ) => {
    setCart((prev) =>
      prev.map((c) => {
        if (c.cartKey !== cartKey) return c;
        const safeUnit = roundCurrency(newUnitPrice);
        const safeBase =
          typeof newBasePrice === 'number' && Number.isFinite(newBasePrice)
            ? roundCurrency(newBasePrice)
            : c.basePrice;
        return {
          ...c,
          price: safeUnit,
          ...(safeBase !== undefined ? { basePrice: safeBase } : {}),
        };
      }),
    );
  };

  const handleRequestSubmitted = (
    request: OrderRequest,
    whatsappUrl: string,
  ) => {
    setTrackedOrders((prev) => {
      const filtered = prev.filter((o) => o.id !== request.id);
      return [
        {
          id: request.id,
          kind: 'request' as const,
          orderNumber: request.requestNumber,
          whatsappUrl,
          requestSnapshot: request,
        },
        ...filtered,
      ].slice(0, 10);
    });
    try {
      sessionStorage.setItem('palm_metric_return_track', request.id);
    } catch {
      // ignore storage failures
    }
    setActiveOrderId(request.id);
    setJustPlacedOrderId(request.id);
  };

  const handleGoToTracker = (requestId: string) => {
    setActiveOrderId(requestId);
    setJustPlacedOrderId(requestId);
    navigate('track');
  };

  const handleGoogleSignIn = async (): Promise<User | null> => {
    setAuthError(null);
    try {
      const user = await signInWithGoogle();
      return user;
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      console.warn('Google sign-in skipped:', code || err);

      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return null;
      }
      if (code === 'auth/credential-already-in-use') {
        setAuthError(COPY[lang].errGoogleCredentialAlreadyInUse);
        return null;
      }
      if (code === 'auth/network-request-failed') {
        setAuthError(COPY[lang].errGoogleNetworkFailed);
        return null;
      }
      if (code === 'auth/configuration-not-found' || code === 'auth/operation-not-allowed') {
        setAuthError(
          lang === 'ar'
            ? `تسجيل الدخول عبر Google غير مفعّل في مشروع ${activeProjectId}. فعّل Authentication → Google في لوحة تحكم Firebase.`
            : `Google Sign-In is not enabled in ${activeProjectId} yet. Enable Authentication → Google in Firebase Console.`,
        );
        return null;
      }
      if (code === 'auth/unauthorized-domain') {
        setAuthError(
          lang === 'ar'
            ? `النطاق (${window.location.hostname}) غير مضاف في Authorized domains داخل Firebase Authentication لمشروع ${activeProjectId}.`
            : `Domain (${window.location.hostname}) is not listed under Firebase Authentication → Settings → Authorized domains in ${activeProjectId}.`,
        );
        return null;
      }
      setAuthError(
        lang === 'ar'
          ? 'تعذر إتمام تسجيل الدخول عبر Google.'
          : 'Could not complete Google Sign-In.',
      );
      return null;
    }
  };

  const handleSeedCatalog = async () => {
    setSeeding(true);
    setMenuError(null);
    try {
      await seedPalmMetricMenuForAdmin();
      setToastTone('success');
      setToastMessage('Palm Metric menu published to Firestore');
    } catch (err) {
      console.error('Failed to seed Palm Metric menu:', err);
      setMenuError(
        err instanceof Error && !err.message.startsWith('{')
          ? err.message
          : lang === 'ar'
            ? 'تعذر نشر القائمة في Firestore. يرجى المحاولة مرة أخرى.'
            : 'Could not publish menu to Firestore. Please try again.',
      );
    } finally {
      setSeeding(false);
    }
  };

  const handleLogin = (phone: string, password: string): string | null => {
    const t = COPY[lang];
    const cleanPhone = phone.trim();
    const cleanPass = password.trim();
    if (!cleanPhone || !cleanPass) return t.errPhonePasswordRequired;

    const match = accounts.find(
      (a) =>
        a.phone.replace(/\s+/g, '') === cleanPhone.replace(/\s+/g, '') &&
        a.password === cleanPass,
    );
    if (!match) return t.errInvalidCredentials;

    setCurrentUserId(match.id);
    navigate('menu');
    return null;
  };

  const handleRegister = (input: {
    name: string;
    phone: string;
    password: string;
    address: string;
    location?: GeoLocation;
  }): string | null => {
    const t = COPY[lang];
    const name = input.name.trim();
    const phone = input.phone.trim();
    const password = input.password.trim();
    let address = input.address.trim();

    if (!name || !phone || !password) {
      return t.errAllFieldsRequired;
    }
    if (!address && input.location) {
      address = `GPS (${input.location.lat}, ${input.location.lng})`;
    }
    if (!address) {
      return t.errAllFieldsRequired;
    }

    const exists = accounts.some(
      (a) => a.phone.replace(/\s+/g, '') === phone.replace(/\s+/g, ''),
    );
    if (exists) return t.errPhoneExists;

    const newAccount: UserAccount = {
      id: `pm_${Date.now()}`,
      name,
      phone,
      password,
      address,
      location: input.location,
    };

    setAccounts((prev) => [...prev, newAccount]);
    setCurrentUserId(newAccount.id);
    navigate('menu');
    return null;
  };

  const handleUpdateUserLocation = (loc: GeoLocation) => {
    if (!currentUserId) return;
    setAccounts((prev) =>
      prev.map((acc) => (acc.id === currentUserId ? { ...acc, location: loc } : acc)),
    );
  };

  const handleLogout = () => {
    setCurrentUserId(null);
  };

  const handleReorder = (items: OrderLineItem[]) => {
    const result = planReorderCart(items, menuItems);
    if (!result.ok) {
      showCartValidationError(result.error, 'reorder');
      return;
    }

    setCart(result.cart);
    navigate('checkout');
  };

  const cartCount = useMemo(
    () => cart.reduce((sum, item) => sum + item.quantity, 0),
    [cart],
  );

  const cartTotal = useMemo(
    () => roundCurrency(cart.reduce((sum, item) => sum + item.price * item.quantity, 0)),
    [cart],
  );

  const canSeedCatalog = useMemo(
    () =>
      isVerifiedAdminActor(
        firebaseUserToAdminActor(currentFirebaseUser, isAdminDocPresent),
      ),
    [currentFirebaseUser, isAdminDocPresent],
  );

  const t = COPY[lang];

  return (
    <MapsApiWrapper lang={lang}>
      <div className="min-h-screen w-full overflow-x-clip flex flex-col bg-[#1A3C2F] text-[#F5F0E6]">
        {mapsQuotaExceeded && (
          <div
            role="alert"
            className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm"
          >
            Map quota exceeded.{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold underline hover:text-amber-950"
            >
              Click here to see instructions on the maps developer site
            </a>{' '}
            to increase your quota.
          </div>
        )}

        <Header
          lang={lang}
          onToggleLang={() => setLang((prev) => (prev === 'ar' ? 'en' : 'ar'))}
          activeView={view}
          onNavigate={navigate}
          currentUser={currentUser}
          hasActiveOrder={Boolean(activeOrderId)}
          cartCount={cartCount}
          showAdminNav={canSeedCatalog}
        />

        {isAlarmRinging && view !== 'track' && activeLiveOrder && (
          <div
            role="alert"
            className="bg-[#C9A227] text-[#142A20] px-4 py-2.5 shadow-md"
          >
            <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => navigate('track')}
                className="flex items-center gap-2 text-xs sm:text-sm font-extrabold cursor-pointer"
              >
                <BellRing className="h-4 w-4 animate-bounce" />
                <span>
                  {activeLiveOrder.orderType === 'pickup'
                    ? lang === 'ar'
                      ? `طلبك (${activeLiveOrder.orderNumber}) جاهز للاستلام الآن!`
                      : `Order ${activeLiveOrder.orderNumber} is ready for pickup!`
                    : lang === 'ar'
                      ? `طلبك (${activeLiveOrder.orderNumber}) جاهز للتوصيل!`
                      : `Order ${activeLiveOrder.orderNumber} is ready for delivery!`}
                </span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => navigate('track')}
                  className="rounded-lg bg-[#1A3C2F] px-3 py-1.5 text-xs font-extrabold text-[#F5F0E6] cursor-pointer"
                >
                  {lang === 'ar' ? 'تتبع الطلب' : 'Track Order'}
                </button>
                <button
                  type="button"
                  onClick={handleStopAlarm}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#142A20] px-3 py-1.5 text-xs font-extrabold text-[#C9A227] cursor-pointer"
                >
                  <BellOff className="h-3.5 w-3.5" />
                  <span>{lang === 'ar' ? 'إيقاف التنبيه' : 'Stop Alarm'}</span>
                </button>
              </div>
            </div>
          </div>
        )}

      <main className="flex-1">
        {view === 'menu' && (
          <motion.div
            key="menu"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
          >
            <MenuPage
              lang={lang}
              billboards={billboards}
              billboardsLoading={billboardsLoading}
              items={menuItems}
              menuLoading={menuLoading}
              menuError={menuError}
              authError={authError}
              onDismissAuthError={() => setAuthError(null)}
              cart={cart}
              storeSettings={storeSettings}
              onQuickAdd={(item, temp) => void handleQuickAdd(item, temp)}
              onUpdateQty={handleUpdateQty}
              onSelectItem={setSelectedItem}
              onOpenInfo={() => navigate('info')}
              canSeedCatalog={canSeedCatalog}
              seeding={seeding}
              onSeedCatalog={handleSeedCatalog}
              onSignInAdmin={handleGoogleSignIn}
              isSignedIn={Boolean(currentFirebaseUser)}
            />
          </motion.div>
        )}

        {view === 'checkout' && (
          <motion.div
            key="checkout"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
          >
            <CheckoutPage
              lang={lang}
              cart={cart}
              menuItems={menuItems}
              currentUser={currentUser}
              firebaseUser={currentFirebaseUser}
              authError={authError}
              storeSettings={storeSettings}
              onUpdateQty={handleUpdateQty}
              onUpdateNote={handleUpdateNote}
              onRefreshCartItemPrice={handleRefreshCartItemPrice}
              onClearCart={() => setCart([])}
              onBackToMenu={() => navigate('menu')}
              onOpenAccount={() => navigate('account')}
              onRequestSubmitted={handleRequestSubmitted}
              onGoToTracker={handleGoToTracker}
            />
          </motion.div>
        )}

        {view === 'track' && (
          <motion.div
            key="track"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
          >
            <OrderTrackerPage
              lang={lang}
              firebaseUser={currentFirebaseUser}
              authError={authError}
              onSignInGoogle={handleGoogleSignIn}
              recentOrders={trackedOrders}
              activeOrderId={activeOrderId}
              activeLiveOrder={activeLiveOrder}
              isAlarmRinging={isAlarmRinging}
              alarmStoppedForOrder={Boolean(
                activeLiveOrder && stoppedAlarmOrderIds.includes(activeLiveOrder.id),
              )}
              onStopAlarm={handleStopAlarm}
              justPlacedOrderId={justPlacedOrderId}
              onSelectOrderId={(id) => {
                setActiveOrderId(id);
                setTrackedOrders((prev) => {
                  if (prev.some((o) => o.id === id)) return prev;
                  const kind = id.startsWith('req_') ? ('request' as const) : ('order' as const);
                  const orderNumber = id.startsWith('req_')
                    ? `REQ-${id.replace(/^req_/, '').replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase() || 'NEW'}`
                    : id.slice(0, 8).toUpperCase();
                  return [{ id, kind, orderNumber }, ...prev].slice(0, 10);
                });
              }}
              onBackToMenu={() => navigate('menu')}
            />
          </motion.div>
        )}

        {view === 'account' && (
          <motion.div
            key="account"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
          >
            <AccountPage
              lang={lang}
              currentUser={currentUser}
              firebaseUser={currentFirebaseUser}
              onLogin={handleLogin}
              onRegister={handleRegister}
              onUpdateLocation={handleUpdateUserLocation}
              onLogout={handleLogout}
              onBackToMenu={() => navigate('menu')}
              onReorder={handleReorder}
            />
          </motion.div>
        )}

        {view === 'info' && (
          <motion.div
            key="info"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
          >
            <InfoPage
              lang={lang}
              currentUser={currentUser}
              storeSettings={storeSettings}
              onBackToMenu={() => navigate('menu')}
            />
          </motion.div>
        )}

        {view === 'admin' && (
          <motion.div
            key="admin"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.25 }}
          >
            <AdminOrderRequestsPage
              lang={lang}
              firebaseUser={currentFirebaseUser}
              isAdminDocPresent={isAdminDocPresent}
              onSignInAdmin={handleGoogleSignIn}
              onBackToMenu={() => navigate('menu')}
              onInspectOrder={(orderId) => {
                setActiveOrderId(orderId);
                navigate('track');
              }}
            />
          </motion.div>
        )}
      </main>

      {toastMessage && (
        <div
          role={toastTone === 'error' ? 'alert' : 'status'}
          aria-live="polite"
          className={`fixed bottom-24 left-1/2 z-40 -translate-x-1/2 flex items-center gap-2 rounded-2xl border px-4 py-2.5 text-xs sm:text-sm font-bold shadow-xl ${
            toastTone === 'error'
              ? 'bg-[#912018] border-[#FDA29B]/45 text-[#FFF5F5]'
              : 'bg-[#132D23] border-[#C9A227]/45 text-[#F5F0E6]'
          }`}
        >
          {toastTone === 'error' ? (
            <AlertCircle className="h-4 w-4 shrink-0 text-[#FDE68A]" />
          ) : (
            <Check className="h-4 w-4 shrink-0 text-[#C9A227]" />
          )}
          <span className="max-w-[85vw] truncate sm:whitespace-nowrap">{toastMessage}</span>
        </div>
      )}

      <MenuItemModal
        lang={lang}
        item={selectedItem}
        cart={cart}
        coffeeOptions={storeSettings.coffeeOptions}
        onClose={() => setSelectedItem(null)}
        onAddToCart={addToCart}
      />

      {view === 'menu' && (
        <FloatingCartBar
          lang={lang}
          itemCount={cartCount}
          total={cartTotal}
          onOpenCheckout={() => navigate('checkout')}
        />
      )}

      <footer className="border-t border-[#C9A227]/20 bg-[#132D23] py-5 px-4 text-center text-xs text-[#F5F0E6]/70">
        {t.footerNote}
      </footer>
      </div>
    </MapsApiWrapper>
  );
}
