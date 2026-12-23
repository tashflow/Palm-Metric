# Palm Metric — Stage 04N.2.4 Customer Restoration Report

**Date:** 2026-11-26T10:06:00Z  
**Stage:** `04N.2.4 — Customer Archive Restoration, Contract Alignment & Release Rebuild`  
**Target Workspace:** `/app/applet` (`https://github.com/tashflow/Palm-Metric`)  
**Archive Artifact:** `palm-metric-stage04n24-customer.zip` (`143` files, `28,158,125` bytes)  
**Archive SHA-256:** `f98e56463fb29a00a78eb1b58dcc915dfa7394da65878fc93e6fc56b310dec88`

---

## 1. Objective & Restoration Scope
Stage `04N.2.4` remediates the Stage `04N.2.3` release-freeze findings for the Customer App **first**, ensuring full Spark contract convergence with the Admin App while keeping production `firestore.rules`, production Firebase data, and GitHub remotes strictly untouched.

---

## 2. Exact Remediations Applied to Customer Workspace (`/app/applet`)

### 2.1 Spark Security Rules & Blueprint Convergence
- **`/firestore.spark.rules`** (local Spark rules only; `firestore.rules` left completely untouched):
  - Updated header to `STAGE 04N.2.4 UNIFIED SPARK SECURITY RULES`.
  - Replaced top-level `match /orderRequestAuditLogs/{auditId}` with nested subcollection `match /auditLogs/{auditId}` inside `match /orderRequests/{requestId}` (`allow get`, `allow list` via `isVerifiedAdminToken()`, `allow create` with Master Gate `exists(...) || existsAfter(...)` + `isValidOrderRequestAuditLog(incoming(), requestId)`, `allow update, delete: if false`).
  - Expanded `isValidOrderRequestAuditLog(data, pathRequestId)` to enforce `data.requestId == pathRequestId`, validate `createdAt == request.time`, verify actor UID (`adminUid == request.auth.uid` or `actorUid == request.auth.uid`, and equality if both exist), allow optional `requestReference` (`^REQ-[a-zA-Z0-9_-]+$`, `5..32` chars), and support the union of canonical Customer and Admin audit actions.
- **`/firebase-blueprint.json`**:
  - Added optional `requestReference` (`maxLength: 32`) to `OrderRequestAuditLog`.
  - Moved collection path from `"/orderRequestAuditLogs/{auditId}"` to `"/orderRequests/{requestId}/auditLogs/{auditId}"`.

### 2.2 Canonical Types, `REQ-` Reference & `pickupWindow` Continuity (`src/types.ts`, `src/lib/firestoreSync.ts`)
- Added `PricingConfigSettings` (`discountEnabled`, `discountType: 'percent' | 'fixed'`, `discountValue`, `discountLabel`, `taxEnabled`, `taxRatePercent`).
- Added `totalSar`, `subtotalHalalas`, `discountHalalas`, `taxHalalas`, `totalHalalas`, and `verifiedAtIso` to `VerifiedPricingBreakdown`.
- Added optional `requestReference` and `pickupWindow` to `OrderRequest`, plus `requestReference` to `OrderRequestAuditEntry` and `Order`.
- Updated `buildCustomerOrderRequestPayload` and `submitCustomerOrderRequest` to generate and persist `requestReference` (`REQ-YYMMDD-XXXX`, matching `^REQ-[a-zA-Z0-9_-]{1,28}$`) and optional `pickupWindow`, while preserving the strict zero-price / zero-privilege contract on `/orderRequests/{requestId}` creation.
- Updated `mapOrderRequestSnapshot` and `mapOrderSnapshot` to preserve `requestReference`, map `pickupWindow`, normalize legacy `in_review`/`under_review` -> `'reviewing'`, and emit both `verifiedPricing.totalSar` and `verifiedPricing.totalBillSar`.

### 2.3 Authoritative Halala Pricing Parity (`src/lib/authoritativePricing.ts`)
- Added `pricingConfig?: PricingConfigSettings | null` to `AuthoritativeCatalogLookup`.
- Aligned `calculateAuthoritativeOrderRequestPricing` and `inspectOrderRequestVerification` with Admin's integer-halala discount/tax calculation (defaulting strictly to `0` when `/settings/pricing` is absent or disabled) and populated both `totalSar` and `totalBillSar` plus halala breakdowns.

### 2.4 Admin Request Transaction & Immutability Fixes (`src/lib/adminOrderRequests.ts`, UI Components)
- Added `parsePricingConfigDoc` and `getPricingConfig()` on `AdminOrderRequestTransactionAdapter` & `defaultAdminOrderRequestStore` (safely catching read failures with `.catch(() => null)`).
- Updated `defaultAdminOrderRequestStore.setAuditLog` to write to nested `doc(db, 'orderRequests', targetRequestId, 'auditLogs', auditId)` and propagate valid `requestReference`.
- Fixed `preserveExistingRequestCore` to preserve `requestReference` and `pickupWindow` across admin updates, resolving the Spark rule immutability failure on requests carrying those fields.
- Updated `approveAndPromoteOrderRequest` to propagate `requestReference` and `approvedByEmail` onto promoted `/orders/{orderId}` and `/orderRequests/{requestId}` docs.
- Updated `subscribeOrderRequestAuditLogs` and `src/components/AdminOrderRequestsPage.tsx` to stream directly from `/orderRequests/{requestId}/auditLogs` for the selected request.
- Updated `src/components/OrderTrackerPage.tsx` to display `${requestReference || requestNumber} · ${requestId}`.

### 2.5 Test & Build Verification (Customer App)
- `npx tsc --noEmit`: **PASS** (exit `0`).
- `npx vite build --outDir /tmp/verify_cust_04n24`: **PASS** (`2,131` modules transformed in `2.03s`, JS `1,573.23 kB`, CSS `66.70 kB`).
- `node scripts/audit-rules.mjs`: **PASS**.
- All Customer & Cross-App suites passed cleanly (`90 / 90` checks including static rule audit; `0` failures).
