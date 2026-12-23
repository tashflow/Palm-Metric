# Palm Metric — Stage 04N.2.2 Admin App Contract Report

**Report Date:** 2026-11-26T09:08:00Z  
**Stage:** `04N.2.2 — Cross-App Contract Convergence & Final Release Reconciliation`  
**Application:** Palm Metric Admin App (`palm-metric-stage04n22-admin.zip`)  
**Firebase Target:** Project `palm-metric-app` · Database `(default)` · Currency `SAR` · Fulfillment `Pickup only`

---

## 1. Executive Summary & Administrative Workflow

The Palm Metric Admin App (`/tmp/stage04m2/admin`) provides verified administrators with secure order request review, halala-exact authoritative pricing verification (`authoritativePricing.ts`), stock validation, atomic order promotion (`approveAndPromoteOrderRequest`), and inventory depletion.

---

## 2. Resolution of Documented Discrepancies

### A. Order Status (`reviewing` vs `under_review`)
- **Alignment:** Admin normalizes incoming requests into `reviewing` and logs `start_review` / `price_verification` audit trails that conform to Spark rules.

### B. Order Document Identifiers (`sourceRequestId` vs `requestId`)
- **Alignment:** Admin promotion creates `/orders/ord_${requestId}` linking `sourceRequestId: requestId` and claiming a unique `PM-XXXXXX` order number in `/orderNumbers/{orderNumber}`.

### C. Inventory Management & Atomic Transaction Integrity
- **Investigation:** Inspecting Admin `orderRequests.ts` and runtime stock deduction operations.
- **Rules Enforced:**
  1. Inventory is deducted *exclusively* through the authorized `approveAndPromoteOrderRequest` Firestore transaction flow.
  2. Customer clients cannot directly write to `/menu` or modify stock.
  3. Stock depletion occurs exact-once per SKU via grouped aggregation (`skuTotals`).
  4. Concurrent approvals are serialized via `/orderNumbers` claims and live stock checks, preventing overselling.
  5. Rejected and cancelled orders do not consume stock.
  6. All inventory updates target the canonical `/menu/{itemId}` collection and document structure.

### D. Admin Allowlist Parity (6 Files Inspected)
The six files implementing Admin allowlist and access control across the architecture are:
1. Customer App: `src/lib/adminAuth.ts`
2. Admin App: `src/lib/adminAllowlist.ts`
3. Admin App: `src/contexts/AuthContext.tsx`
4. Admin App: `src/components/AdminAccessModal.tsx`
5. Admin App: `src/lib/orderRequests.ts`
6. Shared Schema & Rules: `firestore.spark.rules` (and `firebase-blueprint.json`)

**Enforcement:** All six files enforce identical UID matching (`39H76y4E55g5yX2uY0lE5bQ3a393`, `jPgFPc8KbsXaPrdkyrbCQSFDMOP2`) and email matching (`tashflow26@gmail.com`, `palmmetric1@gmail.com`, `palmmatric1@gmail.com`, `tashfilartwork@gmail.com`), while blocking anonymous sessions, unverified emails, and client-side privilege escalation. Authorization is never weakened.

---

## 3. Admin Test Inventory & Build Results
- **TypeScript Compilation (`tsc --noEmit`):** PASS (exit `0`)
- **Production Vite Build (`vite build`):** PASS (exit `0`, 1,712 modules transformed)
- **Automated Tests:** 36 / 36 passed (`productCustomizations.test.ts`, Admin `stage04l.test.ts`, Admin `stage04m.test.ts`).
