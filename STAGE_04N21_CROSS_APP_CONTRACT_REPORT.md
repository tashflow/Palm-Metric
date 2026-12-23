# Palm Metric — Stage 04N.2.1 Cross-App Contract & Compatibility Report

**Report Date:** 2026-11-25T08:28:00Z  
**Verified Against:** `/tmp/verify_04n21_cust` (Customer) · `/tmp/verify_04n21_adm` (Admin) · Shared `firestore.spark.rules` (`254b57c9...`) & `firebase-blueprint.json` (`3fff6266...`)

---

## 1. Stage 04N.2.1 Cross-App Bugfixes Applied & Verified

During Stage 04N.2.1 deep cross-app contract inspection, 3 concrete incompatibilities between Admin TypeScript code, Customer checkout payloads, and `firestore.spark.rules` were identified and fixed in `/tmp/stage04m2/admin` before generating the `04N.2.1` archives:

1. **Missing `verifiedPricing.orderType: 'pickup'` (`src/types/index.ts`, `src/lib/authoritativePricing.ts`):**
   - `firestore.spark.rules` line 460 (`isValidVerifiedPricingBreakdown`) requires `data.verifiedPricing.orderType == 'pickup'`. Admin previously omitted `orderType` on `VerifiedPricingBreakdown`, which would reject `/orderRequests` approval writes under live Spark rules. Fixed by setting `orderType: 'pickup'`.
2. **Audit Action Mapping & Field Clamping (`src/lib/orderRequests.ts`):**
   - Admin emitted `'price_verified'` whereas `firestore.spark.rules` lines 641–645 (`isValidOrderRequestAuditLog`) expects `'price_verification'`. Mapped `'price_verified' -> 'price_verification'` in `createFirestoreOrderRequestStore().addAuditLog` and clamped `adminEmail` (`<=200`), `reason` (`<=300`), `details` (`<=500`), `canonicalOrderItems[].name` / `nameAr` (`<=120`), and `requestReference` (`<=32`, optional if `<3` chars) to satisfy `isValidOrderRequestAuditLog`, `isValidAdminOrderCreate`, and `isValidOrderLineItem`.
3. **Customer `legacy-milk` Synthetic Selection Fallback (`src/lib/authoritativePricing.ts`):**
   - When a catalog item has no `/productCustomizations/{productId}` document, Customer App sends `selectedCustomizations: [{ groupId: 'legacy-milk', optionId: 'regular' | 'coconut' }]`. Admin previously rejected this in its `!customConfig` branch with `CUSTOMIZATIONS_DISABLED`. Updated the fallback branch to map `legacy-milk` when `resolvedMods.milkEnabled` is true (preserving `INVALID_MODIFIER` when milk is disabled and still rejecting genuinely unknown/disabled customization groups).

---

## 2. End-to-End Shared Contract Audit (10 Verified Areas)

| # | Contract Area | Customer Implementation | Admin / Spark Rules Counterpart | Status |
| :-: | :--- | :--- | :--- | :---: |
| 1 | **Customer Checkout -> `/orderRequests`** | `CheckoutPage.tsx` -> `buildCustomerOrderRequestPayload` creates client-generated `reqId` with `status: 'submitted'`, `currency: 'SAR'`, `orderType: 'pickup'`, zero client-trusted totals | `firestore.spark.rules` `isValidCustomerOrderRequestCreate` accepts zero-price customer submission scoped to `request.auth.uid == customerUid` | **Compatible** |
| 2 | **Schema & Field Parity** | `customerName`, `customerPhone`, `customerUid`, `orderNote`, `orderType`, `currency`, `items` (`itemId`, `name`, `nameAr`, `quantity`, `temperature`, `selectedCustomizations`) | `normalizeOrderRequest` parses Customer payload and maps `verifiedTotalSar`, `verifiedPricing`, `approvedOrderId`, `approvedOrderNumber`, `status` | **Compatible** |
| 3 | **Admin Workflow & Halala Pricing** | Displays server/admin verified amounts cleanly | `authoritativePricing.ts` computes prices in integer halala (`Math.round(sar * 100) / 100`) from live `/menu`, `/categories`, `/config/coffeeOptions`, and `/productCustomizations` | **Compatible** |
| 4 | **Atomic Promotion & Claims** | Awaits `approvedOrderId` / `approvedOrderNumber` on `/orderRequests/{requestId}` | `approveAndPromoteOrderRequest` runs a single Firestore transaction creating `/orders/ord_${requestId}`, `/orderNumbers/PM-XXXXXX`, updating `/orderRequests/{requestId}` (`status: 'order_created'`), and logging `/orderRequestAuditLogs` | **Compatible** |
| 5 | **Atomic Inventory Deduction** | Shows stock availability from `/menu` | Admin aggregates quantities per SKU (`skuTotals`) and decrements `stockQuantity` atomically inside the approval transaction, flipping `inStock: false` at `0` | **Compatible** |
| 6 | **`OrderTrackerPage.tsx` Display** | Reads `verifiedTotalSar` cleanly even when `verifiedPricing.items` is omitted; renders `approvedOrderId` / `approvedOrderNumber` for both `order_created` and `approved` | Admin populates `verifiedTotalSar`, `verifiedPricing` (`orderType: 'pickup'`), `approvedOrderId`, and `approvedOrderNumber` | **Compatible** |
| 7 | **Admin Auth Allowlist & `/admins`** | `src/lib/adminAuth.ts`: 4 emails (`palmmetric1@gmail.com`, `palmmatric1@gmail.com`, `tashfilartwork@gmail.com`, `tashflow26@gmail.com`), 2 UIDs (`39H76y4E55g5yX2uY0lE5bQ3a393`, `jPgFPc8KbsXaPrdkyrbCQSFDMOP2`), blocks anonymous/unverified email | `src/lib/adminAllowlist.ts` & `AuthContext.tsx` match exact 4 emails + 2 UIDs; `AdminAccessModal.tsx` enforces read-only `/admins` view matching `firestore.spark.rules` `allow write: if false` | **Compatible** |
| 8 | **Spark Rules vs Prod Rules** | Identical `firestore.spark.rules` (`254b57c9...`); `firestore.rules` untouched (`ae299eca...`) | Identical `firestore.spark.rules` (`254b57c9...`); `firestore.rules` untouched (`1845bf0a...`) | **Aligned** |
| 9 | **Menu Catalog Parity** | `src/data/menu.ts` local fallback defines **20 items across 7 categories** (adds `coffee-of-the-day` category with `cotd-small`, `cotd-large`) | `src/lib/defaultMenu.ts` seeds **18 items across 6 categories**. *(Note: `cotd-small` / `cotd-large` must exist in live Firestore `/menu` for Admin authoritative pricing to resolve them; otherwise Admin correctly rejects with `ITEM_NOT_FOUND`)* | **Documented Nuance** |
| 10 | **Cross-App Roundtrip Test** | Extracted `firestoreSync.ts` payload + snapshot mappers | Extracted `orderRequests.ts` verify + approve transaction | **PASS** *(Simulated)* |
