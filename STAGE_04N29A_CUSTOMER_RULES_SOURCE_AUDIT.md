# Palm Metric — Stage 04N.2.9A Customer Firestore Rules Source Audit

**Audit Date:** 2026-11-28T06:00:00Z  
**Stage:** `04N.2.9A — Customer Firestore Rules Source Audit`  
**Mode:** Strictly Read-Only (existing files modified: `0`; zero rules edits, zero Firestore writes, zero deployments, zero dependency installs)  
**Target Workspace:** `/app/applet` (Palm Metric Customer App — `Verdant — Specialty Coffee & Kitchen`)  
**Expected Firebase Target:** Project `palm-metric-app`, Database `(default)`

---

## Final Verdict: **PASS WITH LIMITATIONS**

The Customer App codebase (`src/lib/firestoreSync.ts`, `src/components/CheckoutPage.tsx`, `src/lib/adminAuth.ts`, `src/lib/adminOrderRequests.ts`) and its unified Spark security rules source (`firestore.spark.rules`) **satisfy all functional and zero-trust security-contract requirements**: customers submit zero-price pickup requests exclusively to `/orderRequests/{requestId}` with `status: 'pending_review'`, cannot directly create `/orders` or alter `/menu` inventory, and Admin promotion enforces immutable `sourceRequestId`, unique `/orderNumbers`, and `getAfter()`/`existsAfter()` transactional binding.

However, the audit is **PASS WITH LIMITATIONS** (rather than an unconditional `PASS`) because:
1. **Deployment-Source Mismatch in `firebase.json`:** `firebase.json:3` still configures `"rules": "firestore.rules"` (the legacy Stage 04E Cloud Functions ruleset that lacks `/orderRequests`, `/orderNumbers`, `/orderRequests/{requestId}/auditLogs`, and `stockQuantity` on `/menu`, and blocks all client `/orders` writes), rather than `firestore.spark.rules`.
2. **Live Deployed Ruleset Unverified:** `.firebaserc` is absent, `.github/workflows/deploy.yml` only deploys static assets to GitHub Pages, and read-only inspection cannot query the live `palm-metric-app` Firestore ruleset. Whether `palm-metric-app` currently runs `firestore.spark.rules` (via manual Console deploy) or legacy `firestore.rules` cannot be verified from disk alone.
3. **No Live Firebase Rules Emulator Execution & Audit Script Coverage Gap:** Java is unavailable in this environment (`which java` -> not installed), preventing `@firebase/rules-unit-testing` / Firebase Rules Emulator execution; meanwhile, `scripts/audit-rules.mjs` audits only legacy `firestore.rules`, not `firestore.spark.rules`.

---

## 1. Inspected Artifacts & Checksums

| Artifact | Path | Lines / Size | SHA-256 | Role in Workspace |
| :--- | :--- | :--- | :--- | :--- |
| Legacy Production Rules | `/firestore.rules` | 494 lines / 32,125 B | `ae299eca53afd201328c7480e702619d534e8c41cdfd83e3e5a6a46b2baa260d` | Legacy Stage 04E server-authoritative Cloud Functions ruleset; referenced by `firebase.json` |
| Unified Spark Rules | `/firestore.spark.rules` | 855 lines / 57,223 B | `1174bdf179fefaaefd8469b6196644358002dc0d93bb81a93dc0ff8b8a9871c6` | Active Stage 04N.2.4 Spark-mode ruleset matching Customer + Admin runtime |
| Firebase CLI Config | `/firebase.json` | 22 lines / 375 B | `cb2fe2e71ef311291226c368b5684cefa5ae9c85c63f8757e997c9e5d2112632` | Points `"firestore.rules"` to `"firestore.rules"` and `"functions"` to `functions/` |
| Project Aliases | `/.firebaserc` | **Absent** | N/A | No default Firebase CLI project alias checked in |
| Schema Blueprint | `/firebase-blueprint.json` | 372 lines / 17,444 B | `5a6778ca3984f2d374ff67a5e10f12c9cc745fe5906704503f165c0e6fb0d8c9` | Documents all 13 collections/subcollections including `/orderRequests`, `/auditLogs`, `/orderNumbers`, `/orders` |
| Sandbox Config (Unused) | `/firebase-applet-config.json` | Unimported | N/A | AI Studio sandbox metadata (`universal-nomad-kwpgt`); **not imported** by `src/` |
| Package Manifest | `/package.json` | 40 lines / 983 B | `e1445707d53a5771e7b17ba07a25e8d70328d0f70ba290b128def10a5f8f543d` | Contains `dev`, `build`, `preview`, `clean`, `lint` only (no Firebase deploy scripts) |
| CI/CD Workflow | `/.github/workflows/deploy.yml` | 55 lines / 1,114 B | — | Builds Vite `./dist` and deploys to GitHub Pages only |

---

## 2. Deployment Configuration & Runtime Firebase Binding

### 2.1 Runtime SDK Initialization (`src/lib/firebase.ts`)
- **`src/lib/firebase.ts:24-38, 42`:** Initializes Firebase Client SDK with `projectId: 'palm-metric-app'`, `appId: '1:522581928710:web:993ecee99d938707fc8c87'`, `authDomain: 'palm-metric-app.firebaseapp.com'`, and `getFirestore(app)` (binding to the **`(default)`** Firestore database).
- **`src/lib/firebase.ts:123-152`:** `ensureGuestFirebaseSession()` establishes an authenticated Firebase Anonymous session before Customer writes to `/orderRequests`.
- **`src/lib/firebase.ts:39-41`:** `getFunctions(app, 'us-central1')` is instantiated, **but grep across `src/` confirms zero runtime calls** to `createPalmMetricOrder` or `httpsCallable`.
- **`firebase-applet-config.json`:** Contains unrelated sandbox project metadata (`universal-nomad-kwpgt`) and is never imported in `src/`.

### 2.2 Deployment-Source Certainty Analysis
- **`firebase.json:1-4`:** Explicitly maps `"firestore": { "rules": "firestore.rules" }`. Any unmodified `firebase deploy --only firestore:rules` command executed from `/app/applet` would deploy legacy Stage 04E `/firestore.rules`, **NOT** `/firestore.spark.rules`.
- **`firebase.json:5-20` & `functions/src/index.ts:1-72`:** Retains the legacy Stage 04E Cloud Functions codebase (`createPalmMetricOrder`), even though the Customer App now operates on the Spark `/orderRequests` workflow.
- **No Automated Firebase Deployments Found:**
  - `/.firebaserc` does not exist in the repository (`ls: cannot access '.firebaserc': No such file or directory`).
  - `/.github/workflows/deploy.yml:1-55` deploys only the static Vite `./dist` bundle via `actions/deploy-pages@v4`.
  - `/package.json:6-12` defines no `firebase deploy` scripts.
  - `/scripts/build-04n24-archives.mjs:111-112` packages both `firestore.rules` and `firestore.spark.rules` inside release archives without renaming either file.
- **Certainty Verdict:** Local inspection **cannot confirm** which ruleset is currently live in `palm-metric-app`. If `palm-metric-app` currently runs `/firestore.rules`, Customer `/orderRequests` submission and Admin client-side Spark order promotion will **both fail at runtime with `permission-denied`**. Live execution of the Customer/Admin Spark contract requires `/firestore.spark.rules` (or an updated ruleset deployed from it) to be active in `palm-metric-app`.

---

## 3. Rules Comparison: `firestore.rules` vs `firestore.spark.rules` vs In-App Snippet

| Capability / Collection | `/firestore.rules` (Legacy Stage 04E, 494 lines) | `/firestore.spark.rules` (Active Spark Contract, 855 lines) | `MenuPage.tsx:116-123` (`recommendedRules` Helper) |
| :--- | :--- | :--- | :--- |
| Global default deny | `match /{document=**} { allow read, write: if false; }` (`6-8`) | `match /{document=**} { allow read, write: if false; }` (`28-30`) | Implicit (read-only snippet; never deployed) |
| Admin UID Allowlist | `['39H76y4E55g5yX2uY0lE5bQ3a393']` only (`42`) — **missing 2nd UID** | `['39H76y4E55g5yX2uY0lE5bQ3a393', 'jPgFPc8KbsXaPrdkyrbCQSFDMOP2']` (`61-64`) | Not present |
| Admin Email Allowlist | Case-sensitive `request.auth.token.email in [...]` (`35-40`) | Case-insensitive `request.auth.token.email.lower() in [...]` (`70-75`), requires `email_verified == true` and non-anonymous (`49-59, 66-69`) | Not present |
| `/menu/{itemId}` stock fields | Does **not** allow `stockQuantity` or `stockCount` (`119-134`) | Allows `stockQuantity` & `stockCount` (`160`), integer bounds `0..1000000` (`210-211`); Admin-only writes (`727-730`) | `allow list: if resource.data.inStock == true;` (`119`) |
| `/settings/{settingId}` pricing fields | Lacks `taxEnabled`, `taxRatePercent`, `discount*` fields | Allows `taxEnabled`, `taxRatePercent`, `discountEnabled`, `discountType`, `discountValue`, `discountLabel` (`316, 332-337`); Admin-only writes (`753-754`) | Not present |
| `/orderRequests/{requestId}` | **ABSENT** (all reads/writes denied by catch-all `6-8`) | Customer create (`status == 'pending_review'`, `customerUid == request.auth.uid`, zero prices, `requestSource` in `['customer-app-spark', 'palm-metric-customer-preview']`), owner/Admin read, Admin-only update (`773-783`) | Not present |
| `/orderRequests/{requestId}/auditLogs/{auditId}` | **ABSENT** | Admin get/list/create only, `exists()` or `existsAfter()` Master Gate on parent `/orderRequests`, `update, delete: if false` (`633-675, 785-795`) | Not present |
| `/orderNumbers/{orderNumber}` | **ABSENT** | Admin get/list/create only with `existsAfter(/orders/$(data.orderId))` binding, `update, delete: if false` (`585-596, 799-804`) | Not present |
| `/orders/{orderId}` create | `allow create: if false;` (`454`) — blocks **all** clients (requires Stage 04E Cloud Function) | `isAdmin() && isValidAdminOrderCreate(incoming(), orderId)` (`815`, `537-583`) — blocks customers/anonymous, requires `sourceRequestId`, `approvedBy == request.auth.uid`, `status == 'Pending'`, and bidirectional `getAfter()`/`existsAfter()` checks | Not present |
| `/orders/{orderId}` update | Admin-only, `['status', 'updatedAt']` (`455-456`), `isValidOrderUpdate` (`327-351`) lacks `sourceRequestId`, `discountTotal`, `taxTotal`, `paymentMethod` | Admin-only, `['status', 'updatedAt']` (`816-817`), `isValidOrderUpdate` (`598-631`) locks `sourceRequestId`, `requestReference`, `totalBill`, `items`, `customerUid`, `approvedBy`, `paymentMethod`, `subtotal`, `discountTotal`, `taxTotal` | Not present |
| `/admins/{adminId}` | Immutable from clients (`allow create, update, delete: if false;`, `487-491`) | Immutable from clients (`allow create, update, delete: if false;`, `848-852`) | Not present |

### Embedded Rules Helper Check (`src/components/MenuPage.tsx`)
- **`src/components/MenuPage.tsx:116-130, 540-563`:** `recommendedRules` is a 7-line read troubleshooting snippet (`menu`, `billboards`, `mediaAssets`) displayed only in an error banner when `/menu` fails with `permission-denied`, allowing the operator to copy it to the clipboard. It has no order/write rules and is not referenced by any deployment or build tool.

---

## 4. Customer Write Paths & Security Contract Verification

A complete scan of `src/` (`collection(db,...)`, `doc(db,...)`, `setDoc`, `addDoc`, `updateDoc`, `deleteDoc`, `writeBatch`, `runTransaction`) confirms every Customer Firestore write path:

| Write Path / Call Site | Target Collection | Caller Guard & Payload Contract | Security Result |
| :--- | :--- | :--- | :--- |
| `CheckoutPage.tsx:317` -> `submitCustomerOrderRequest` -> `firestoreSync.ts:968` | `/orderRequests/{requestId}` | Built via `buildCustomerOrderRequestPayload` (`firestoreSync.ts:807-952`); forces `status: 'pending_review'`, `orderType: 'pickup'`, `currency: 'SAR'`, `requestSource: 'customer-app-spark'`, `customerUid: cleanUid`; validates `items` (`1..50`, integer `quantity` `1..99`, `itemId` regex) and **omits all prices, discounts, taxes, totals, and approval fields** | **PASS** |
| `fcm.ts:38-39` | `/fcmTokens/{uid_prefix}` | Requires `auth.currentUser`, writes `uid == auth.currentUser.uid`, `token`, `updatedAt`, `userAgent` | **PASS** (matches `firestore.spark.rules:837-845`) |
| `App.tsx:549` -> `seedPalmMetricMenuForAdmin` (`firestoreSync.ts:1428-1462`) | `/menu/{itemId}` | UI-gated by `canSeedCatalog = isVerifiedAdminActor(...)` (`App.tsx:717-723`) and rules-gated by `isAdmin()` (`firestore.spark.rules:727-729`) | **PASS** |
| `AdminOrderRequestsPage.tsx` -> `adminOrderRequests.ts:159-218` | `/orderRequests`, `/orders`, `/orderNumbers`, `/menu`, `/orderRequests/{id}/auditLogs` | Embedded admin review/promotion module; gated client-side by `AdminOrderRequestsPage.tsx:147, 172` (`isVerifiedAdminActor`) + `assertVerifiedAdminActor` (`adminAuth.ts:87-96`) and rules-gated by `isAdmin()` (`firestore.spark.rules:728, 781, 788, 802, 815`) | **PASS** |

### Required Security Checks Checklist

1. **Customer must not directly create final `/orders`:**
   - **Source Code:** Zero Customer checkout paths write to `/orders`. `CheckoutPage.tsx:308-326` calls `submitCustomerOrderRequest`, which writes solely to `/orderRequests/{requestId}` (`firestoreSync.ts:964-968`).
   - **Rules (`firestore.spark.rules:815, 537-583`):** `/orders/{orderId}` `allow create` requires `isAdmin() && isValidAdminOrderCreate(incoming(), orderId)` (`isAdmin()` excludes all anonymous and non-allowlisted users).
   - **Rules (`firestore.rules:454`):** `allow create: if false;` denies all client creates.
   - **Status:** **PASS**.

2. **Customer order submission must use `/orderRequests` with `pending_review`:**
   - **Source Code:** `buildCustomerOrderRequestPayload` (`firestoreSync.ts:949-950`) hardcodes `status: 'pending_review'` and `requestSource: 'customer-app-spark'`.
   - **Rules (`firestore.spark.rules:780, 414-415`):** `isValidOrderRequestCreate` enforces `data.status == 'pending_review'`, `data.requestSource in ['customer-app-spark', 'palm-metric-customer-preview']`, `data.createdAt == request.time`, `data.updatedAt == request.time`, and `data.keys().hasOnly([...])` excluding all pricing/approval keys.
   - **Caveat (`firestore.rules`):** Missing `/orderRequests` entirely; would fail if deployed live.
   - **Status:** **PASS (Customer code & `firestore.spark.rules`) / BLOCKED IF `firestore.rules` IS DEPLOYED LIVE**.

3. **Customer must not approve requests or modify inventory:**
   - **Rules (`firestore.spark.rules:781, 420-509`):** `/orderRequests` `allow update` requires `isAdmin()`. Customers cannot transition status out of `pending_review`, set `verifiedTotalSar`/`verifiedPricing`/`approvedOrderId`, or delete requests (`allow delete: if false` at `782`).
   - **Rules (`firestore.spark.rules:727-730`):** `/menu/{itemId}` `allow create, update, delete` requires `isAdmin()`. Customers cannot decrement or tamper with `stockQuantity`/`stockCount`/`inStock`.
   - **Status:** **PASS**.

4. **Admin-only order promotion & immutable `sourceRequestId`:**
   - **Rules (`firestore.spark.rules:480-495, 537-583, 598-631`):**
     - Promoting `/orderRequests/{requestId}` to `order_created`/`approved` requires `isAdmin()`, `approvedBy == request.auth.uid`, `approvedAt == request.time`, and bidirectional `existsAfter`/`getAfter` checks linking `/orders/$(data.approvedOrderId)` (`sourceRequestId == reqId`, `customerUid`, `orderNumber`, `totalBill == verifiedTotalSar`).
     - Creating `/orders/{orderId}` requires `isAdmin()`, `sourceRequestId` (`isValidId`), `paymentMethod == 'pay_on_pickup'`, `paymentStatus in ['unpaid', 'paid']`, `status == 'Pending'`, `approvedBy == request.auth.uid`, and `getAfter` validation against `/orderRequests/$(data.sourceRequestId)` and `/orderNumbers/$(data.orderNumber)`.
     - Subsequent `/orders/{orderId}` updates (`816-817, 598-631`) restrict `affectedKeys().hasOnly(['status', 'updatedAt'])` and enforce `data.sourceRequestId == existing().sourceRequestId` (`623`).
   - **Runtime (`src/lib/adminOrderRequests.ts:520-890`):** Uses deterministic order ID `ord_<requestId>`, allocates unique `PM-XXXXXX` via `/orderNumbers/{orderNumber}`, atomically deducts `stockQuantity`/`stockCount`, blocks re-promotion after terminal `rejected`/`cancelled` (`552-565`), validates `targetOrder.sourceRequestId === requestId` (`590-604, 651`), and writes two immutable nested audit log entries (`approve_and_promote`, `order_promotion`).
   - **Status:** **PASS (under `firestore.spark.rules`) / INCOMPATIBLE WITH `firestore.rules`**.

5. **Field validation & UID ownership constraints:**
   - **Customer Read/Write Ownership (`firestore.spark.rules:774-780, 809-814`):**
     - `/orderRequests/{requestId}` `allow create`: `data.customerUid == request.auth.uid` (`404`), `data.requestId == docRequestId` (`402`).
     - `/orderRequests/{requestId}` & `/orders/{orderId}` `allow get` / `allow list`: `isVerifiedAdminToken()` / `isAdmin()` or `customerUid == request.auth.uid` (no blanket `allow list: if true;` and no `get()`/`exists()` inside `allow list` rules).
     - `/orderRequests/{requestId}/auditLogs/{auditId}`: Admin-only read/create; customers have zero read or write access (`785-795`).
   - **Admin Allowlist Parity (`src/lib/adminAuth.ts:3-13` vs `firestore.spark.rules:58-78`):**
     - UIDs: `39H76y4E55g5yX2uY0lE5bQ3a393`, `jPgFPc8KbsXaPrdkyrbCQSFDMOP2` (exact match).
     - Emails: `palmmetric1@gmail.com`, `palmmatric1@gmail.com`, `tashfilartwork@gmail.com`, `tashflow26@gmail.com` (exact match, case-insensitive in both `.toLowerCase()` / `.lower()`).
   - **Status:** **PASS**.

---

## 5. Cross-App Contract Compatibility & Identified Security / Operational Gaps

### 5.1 Compatibility with Admin App & Expected Spark Backend (`palm-metric-app`, `(default)`)
- **Database & Project Binding:** Matches `palm-metric-app` and `(default)` (`src/lib/firebase.ts:27, 36`).
- **Blueprint Alignment (`firebase-blueprint.json:317-370`):** Documents `/orderRequests/{requestId}`, `/orderRequests/{requestId}/auditLogs/{auditId}`, `/orderNumbers/{orderNumber}`, `/orders/{orderId}`, `/menu/{itemId}`, `/productCustomizations/{productId}`, `/settings/{settingId}`, `/admins/{adminId}`, `/fcmTokens/{tokenId}`, `/reports/{reportId}`, matching `firestore.spark.rules`.
- **Canonical Status & Identifier Alignment:**
  - Initial Customer status: `'pending_review'`; Admin in-review status: `'reviewing'` (Customer tracker also normalizes legacy `'under_review' -> 'reviewing'`).
  - Promoted `/orders/{orderId}` includes `sourceRequestId`, optional `requestReference`, `paymentMethod: 'pay_on_pickup'`, `paymentStatus`, `approvedBy`, `discountTotal`, `taxTotal`, `orderNumber`, and `status: 'Pending'`.
  - Both `firestore.spark.rules` (`7-8`, `STAGE_04N24_FIREBASE_CONFIGURATION_REPORT.md:29`) and `firebase-blueprint.json` (`30`) match the Stage 04N.2.4 SHA-256 digests (`1174bdf1...` and `5a6778ca...`) recorded for the unified Admin/Customer Spark contract.

### 5.2 Identified Security Gaps, Rule Edge Cases & Discrepancies

1. **[HIGH — Deployment Configuration Risk] `firebase.json` Points to Legacy `firestore.rules`:**
   - `firebase.json:3` references `"firestore.rules"`, which has **no** `/orderRequests`, `/orderRequests/{id}/auditLogs`, or `/orderNumbers` match blocks, **blocks** Admin client `/orders` creation (`454`), **rejects** `stockQuantity`/`stockCount` on `/menu` (`119-134`), **omits** Admin UID `jPgFPc8KbsXaPrdkyrbCQSFDMOP2` (`42`), and uses **case-sensitive** email matching (`35`).
   - Deploying via `firebase deploy --only firestore:rules` from this repo as-is would break the Spark checkout and Admin promotion flow in production.

2. **[MEDIUM — Audit Tooling Blindspot] `scripts/audit-rules.mjs` Does Not Audit `firestore.spark.rules`:**
   - `scripts/audit-rules.mjs:5` reads `firestore.rules` and checks Stage 04E invariants (`allow create: if false;` on `/orders`, `/idempotencyKeys`). Running `audit-rules.mjs` gives a `PASS` without verifying `/orderRequests`, `/orderNumbers`, `/orderRequests/{requestId}/auditLogs`, or Spark `/orders` promotion guards.

3. **[MEDIUM — Spark Client-Trust Boundary] Inherent Spark Plan Limitation (`firestore.spark.rules:20-24`):**
   - Because Spark Plan has no Cloud Functions triggers, Firestore Rules cannot loop over arbitrary `items[]` to compute server-side catalog totals, discounts, taxes, or stock decrements. Authoritative pricing calculation (`authoritativePricing.ts`) and atomic stock deduction (`adminOrderRequests.ts`) execute inside the authenticated verified Admin client's Firestore transaction. If an allowlisted Admin account is compromised, rules enforce numeric bounds (`>= 0 && <= 100000`), `paymentMethod`, `customerUid` consistency, and `getAfter()` linkage, not catalog price recalculation inside CEL.

4. **[LOW-MEDIUM — Firestore CEL Array-Element Coverage] Rules Validate Only `[0]` of Array Payloads:**
   - In `firestore.spark.rules:413` (`isValidOrderRequestItem(data.items[0])`), `382-387` (`item.selectedCustomizations[0]`), and `557` (`isValidOrderLineItem(data.items[0])`), Firestore Rules structurally validate index `0` of `items` and `selectedCustomizations`, rather than every element `[1..N]` (due to CEL lack of list `all()` quantifiers in Rules v2). Items `1..N` rely on client validation (`firestoreSync.ts:856-929`) and verified Admin transaction validation during pricing/promotion.

5. **[LOW — Documentation & Cross-App Test Harness Allowlist Drift]:**
   - `scripts/stage04n24.crossapp.test.ts:60-69` and `STAGE_04N24_FIREBASE_CONFIGURATION_REPORT.md:38` list stale/placeholder Admin identifiers (`X7q3Z6aJ1iQ5eP9vK3nL2rM8tY12`, `palm.metric@gmail.com`, `admin@palmmetric.com`, `tashflow1@gmail.com`) that do **not** match the actual allowlist in `src/lib/adminAuth.ts:3-13` and `firestore.spark.rules:61-75`.

6. **[LOW — Unused Legacy Cloud Functions Codebase]:**
   - `functions/src/index.ts` and `firebase.json:5-20` retain `createPalmMetricOrder` (Stage 04E), while `functions/src/__tests__/orderEngine.test.ts:836-864` asserts against legacy `../firestore.rules` (`allow create: if false;`).

---

## 6. Executed Verification Evidence (Read-Only, This Session)

All commands were executed directly in `/app/applet` without modifying any files:

| Command | Result | Scope & Limitations |
| :--- | :--- | :--- |
| `node scripts/audit-rules.mjs` | **PASS** (exit `0`) | Static regex assertions against `firestore.rules` & `firebase-blueprint.json` (Stage 04E only; does not inspect `firestore.spark.rules`). |
| `npx tsx scripts/stage04k.test.ts` | **17 passed, 0 failed** | Customer `/orderRequests` payload sanitization, zero-price guarantees, UID ownership, duplicate prevention, static check of `firestore.spark.rules`, zero `httpsCallable` calls. |
| `npx tsx scripts/stage04l.test.ts` | **20 passed, 0 failed** | Admin auth enforcement, halala pricing, stock checks, review/verify/promote/reject state machine, audit log creation, static `firestore.spark.rules` checks. |
| `npx tsx scripts/stage04l1.test.ts` | **12 passed, 0 failed** | Privilege escalation blocks, audit log blocks, concurrent atomic stock deduction, SKU split-line oversell prevention, `PM-XXXXXX` collisions, static `firestore.spark.rules` checks. |
| `npx tsx scripts/stage04m.test.ts` | **8 passed, 0 failed** | Admin allowlist, `/admins` lock, Spark category/orderRequest/order compatibility, WhatsApp summary contract. |
| `npx tsx scripts/stage04m2.customer.test.ts` | **6 passed, 0 failed** | Zero-price `/orderRequests`, duplicate checkout idempotency, `under_review -> reviewing` normalization, allowlist parity (`jPgFPc8KbsXaPrdkyrbCQSFDMOP2` + 4 emails). |
| `npx tsx scripts/stage04n.test.ts` | **6 passed, 0 failed** | In-memory rules/security boundary scenarios, e2e Spark request -> promotion -> stock deduction, rejection flow. |
| Firebase Rules Emulator (`@firebase/rules-unit-testing`) | **NOT EXECUTED (BLOCKED)** | `which java` unavailable in container (`NO_JAVA`); rules evaluation relies on static AST/text checks and in-memory TS harnesses rather than live Firestore Emulator runtime. |
| `scripts/stage04n24.crossapp.test.ts` | **NOT EXECUTED** | Requires separate local Admin App workspace on disk (`src/lib/orderRequests.ts`). |

---

## 7. Unresolved Questions

1. **What ruleset is currently deployed live on Firebase project `palm-metric-app` (`(default)`)?**  
   Local files show both `firestore.rules` (legacy Stage 04E, referenced by `firebase.json`) and `firestore.spark.rules` (unified Spark rules), with no `.firebaserc` or rules deployment CI job. Live inspection in Firebase Console or via authenticated `firebase` CLI (`firebase firestore:rules:get` in an authorized session) is required to confirm whether live production currently matches `firestore.spark.rules` or `firestore.rules`.
2. **Is `firestore.spark.rules` intended to replace `firestore.rules` in `firebase.json` when deploying to the Spark target?**  
   Until reconciled, keeping `firebase.json` pointed to `firestore.rules` creates an operational hazard if `firebase deploy --only firestore:rules` is ever run.
3. **Should legacy `functions/` (`createPalmMetricOrder`) remain archived for future Blaze upgrade or be retired from `firebase.json`?**  
   Keeping `functions/` in `firebase.json` implies Blaze Functions deployment tooling alongside a Spark-only client runtime.
4. **Why do `scripts/stage04n24.crossapp.test.ts:60-69` and `STAGE_04N24_FIREBASE_CONFIGURATION_REPORT.md:38` reference different Admin UID/email examples than `src/lib/adminAuth.ts` and `firestore.spark.rules`?**  
   Needs confirmation whether those were test-only placeholders or remnants of an earlier Admin snapshot.
