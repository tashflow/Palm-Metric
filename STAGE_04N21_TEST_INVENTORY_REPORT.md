# Palm Metric — Stage 04N.2.1 Test Inventory & Execution Report

**Report Date:** 2026-11-25T08:28:00Z  
**Execution Target:** Freshly extracted canonical archives (`/tmp/verify_04n21_cust` and `/tmp/verify_04n21_adm`)

---

## 1. TypeScript Compilation & Production Build Results (Extracted Archives)

| Application | Command | Outcome | Exit Code | Notes |
| :--- | :--- | :---: | :---: | :--- |
| **Customer App** | `npx tsc --noEmit` | **PASS** | `0` | Zero TypeScript errors |
| **Customer App** | `npx vite build --outDir /tmp/verify_build_04n21_cust` | **PASS** | `0` | Production bundle built (`2.11s`) |
| **Admin App** | `npx tsc --noEmit` | **PASS** | `0` | Zero TypeScript errors |
| **Admin App** | `npx vite build --outDir /tmp/verify_build_04n21_adm` | **PASS** | `0` | Production bundle built cleanly |

---

## 2. Complete Automated Test Suite Inventory (`118 / 118` Passed)

All suites below were executed verbatim against the freshly extracted Stage 04N.2.1 trees (`0` weakened, `0` skipped, `0` failed):

### 2.1 Customer App Suites (`82 / 82` Passed)

| Suite File | Command | Passed | Failed | Skipped | Classification | Scope |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| `scripts/stage04d.test.ts` | `npx tsx scripts/stage04d.test.ts` | 12 | 0 | 0 | Pure Unit / Simulated | Product IDs, legacy cart migration, halala rounding, WhatsApp, i18n |
| `scripts/stage04k.test.ts` | `npx tsx scripts/stage04k.test.ts` | 17 | 0 | 0 | Pure Unit / Simulated | Zero-price `/orderRequests`, UID ownership, field bounds, idempotency |
| `scripts/stage04l.test.ts` | `npx tsx scripts/stage04l.test.ts` | 20 | 0 | 0 | Pure Unit / Simulated | Admin auth checks, SAR pricing math, stock gating, promotion, tracker |
| `scripts/stage04l1.test.ts` | `npx tsx scripts/stage04l1.test.ts` | 12 | 0 | 0 | Pure Unit / Simulated | Privilege escalation blocks, atomic stock deduction, `PM-` claim collision |
| `scripts/stage04m.test.ts` | `npx tsx scripts/stage04m.test.ts` | 8 | 0 | 0 | Pure Unit / Simulated | Customer-Admin contract parity, Spark rule invariants |
| `scripts/stage04m2.customer.test.ts` | `npx tsx scripts/stage04m2.customer.test.ts` | 6 | 0 | 0 | Pure Unit / Simulated | Zero-price payload, retry idempotency, tracker mapping, allowlist parity |
| `scripts/stage04n.test.ts` | `npx tsx scripts/stage04n.test.ts` | 6 | 0 | 0 | Simulated Spark Env | In-memory Firestore Spark rule boundaries, pricing, concurrency locks |
| `scripts/audit-rules.mjs` | `node scripts/audit-rules.mjs` | 1 | 0 | 0 | Static Rules Audit | `firestore.rules` & `firebase-blueprint.json` schema/security check |
| **Customer Total** | — | **82** | **0** | **0** | **Deterministic Local** | — |

### 2.2 Admin App Suites (`36 / 36` Passed)

| Suite File | Command | Passed | Failed | Skipped | Classification | Scope |
| :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| `src/lib/productCustomizations.test.ts` | `npx tsx src/lib/productCustomizations.test.ts` | 10 | 0 | 0 | Pure Unit / Static | Option/group validation, halala pricing, `firestore.rules === FIRESTORE_RULES_TEXT` |
| `scripts/stage04l.test.ts` | `npx tsx scripts/stage04l.test.ts` | 18 | 0 | 0 | Pure Unit / Simulated | Admin allowlist, Spark rule invariants (`isValidAdminOrderCreate`, `/orderNumbers`, `/orderRequestAuditLogs`), stock decrement, rejection |
| `scripts/stage04m.test.ts` | `npx tsx scripts/stage04m.test.ts` | 8 | 0 | 0 | Pure Unit / Simulated | Blueprint parity, request normalization, stock decrement (`10 -> 8`), `/orderNumbers` claim, idempotent replay |
| **Admin Total** | — | **36** | **0** | **0** | **Deterministic Local** | — |

### 2.3 Cross-App Extracted Roundtrip Verification (`1 / 1` Ad-Hoc Script Passed)
- Executed `/tmp/verify_cross_app_04n21.ts` importing extracted Customer `firestoreSync.ts` + extracted Admin `orderRequests.ts` together (then deleted temp script):
  - Customer `buildCustomerOrderRequestPayload` (`v60-ethiopia-hot-cold` qty `2`, `legacy-milk: coconut`, `Hot`) -> Admin `verifyOrderRequest` (`totalBillSar: 36`, `breakdown.orderType: 'pickup'`) -> Admin `approveAndPromoteOrderRequest` (`ord_req_cross_04n21_test01`, `PM-896371`, stock `10 -> 8`, audit actions `['verify_request', 'price_verification', 'approve_and_promote', 'order_promotion']`) -> Customer `mapOrderRequestSnapshot` (`status: 'order_created'`, `verifiedTotalSar: 36`) & `mapOrderSnapshot` (`total: 36`, `milkOption: 'coconut'`, `milkExtraPrice: 3`) -> **`CROSS_APP_ROUNDTRIP_PASS`**.

### 2.4 Live Firebase Emulator Execution (`BLOCKED`)

| Gate | Command | Status | Classification | Reason |
| :--- | :--- | :---: | :---: | :--- |
| **Firebase Auth & Firestore Emulator** | `firebase emulators:start --only auth,firestore --project palm-metric-app` | **`BLOCKED`** | Live Emulator Runtime | `NO_JAVA`: `Error: Could not spawn java -version. Please make sure Java is installed and on your system PATH.` |

---

## 3. Reconciliation of Conflicting Test Counts (`118` vs `148`)

| Metric | Customer Count | Admin Count | Total | Resolution |
| :--- | :---: | :---: | :---: | :--- |
| **Verified On-Disk Suites** | **82** (`12+17+20+12+8+6+6+1`) | **36** (`10+18+8`) | **118** | **Canonical count** verified verbatim from extracted 04N.2.1 trees |
| **Externally Claimed Count** | 69 (`12+17+20+12+8`) | 79 *(absent)* | 148 | **Rejected** — `69` omits `04m2.customer.test.ts` (6), `04n.test.ts` (6), and `audit-rules.mjs` (1); the `43` extra Admin tests (`79 - 36`) do not exist in `/tmp/stage04m2/admin` or upstream `54e5453` |
