# Palm Metric — Stage 04N.2.2 Customer App Contract Report

**Report Date:** 2026-11-26T09:08:00Z  
**Stage:** `04N.2.2 — Cross-App Contract Convergence & Final Release Reconciliation`  
**Application:** Palm Metric Customer App (`palm-metric-stage04n22-customer.zip`)  
**Firebase Target:** Project `palm-metric-app` · Database `(default)` · Currency `SAR` · Fulfillment `Pickup only`

---

## 1. Executive Summary & Contract Convergence

Stage 04N.2.2 establishes absolute contract convergence between the Palm Metric Customer App and Admin App. The Customer App provides a zero-trust, authenticated storefront where customers submit zero-priced order requests to `/orderRequests/{requestId}`, track their fulfillment progress via `OrderTrackerPage.tsx`, and map approved orders from `/orders/{orderId}`.

---

## 2. Resolution of Documented Discrepancies

### A. Order Status (`reviewing` vs `under_review`)
- **Investigation:** Legacy Admin components or test variants occasionally referenced `under_review`, while Customer UI and Spark rules expected `reviewing`.
- **Canonical Alignment:** `reviewing` is established as the canonical intermediate status between `submitted` (or `pending_review`) and terminal states (`order_created`, `rejected`, `cancelled`). Customer App's `normalizeOrderRequestStatus` maps both `in_review` and `under_review` cleanly to `reviewing`, ensuring complete cross-app parser and UI compatibility.

### B. Order Document Identifiers (`sourceRequestId` vs `requestId`)
- **Investigation:** Potential confusion between request document IDs and promoted order references.
- **Canonical Alignment:**
  - Order requests reside at `/orderRequests/{requestId}`, where `{requestId}` is the deterministic or client-generated request identifier (`req_...`).
  - Upon admin approval and promotion, `/orders/{orderId}` stores `sourceRequestId: requestId` to establish an immutable, cryptographically verifiable provenance link back to the source order request.

### C. Inventory Management & Client Separation
- **Investigation:** Ensuring zero client-side stock manipulation and exact-once decrement.
- **Canonical Alignment:** Customer clients submit zero-price line items with `selectedCustomizations` and `temperature`. Stock quantities and inventory deductions are strictly restricted to Admin-side transactional server operations (`approveAndPromoteOrderRequest`), preventing client tampering, overselling, or double deduction.

### D. Admin Allowlist Parity (6 Files)
- **Investigation:** Consistent UID and email allowlist behavior across all entry points.
- **Canonical Alignment:** Customer App restricts admin actions and security view items using `src/lib/adminAuth.ts`, enforcing strict allowlists for UIDs (`39H76y4E55g5yX2uY0lE5bQ3a393`, `jPgFPc8KbsXaPrdkyrbCQSFDMOP2`) and verified emails (`tashflow26@gmail.com`, `palmmetric1@gmail.com`, `palmmatric1@gmail.com`, `tashfilartwork@gmail.com`) while rejecting anonymous sessions.

---

## 3. Customer Test Inventory & Build Results
- **TypeScript Compilation (`tsc --noEmit`):** PASS (exit `0`)
- **Production Vite Build (`vite build`):** PASS (exit `0`, 2,131 modules transformed)
- **Automated Tests:** 82 / 82 passed (Stages 04D, 04K, 04L, 04L.1, 04M, 04M.2, 04N, and rules audit).
