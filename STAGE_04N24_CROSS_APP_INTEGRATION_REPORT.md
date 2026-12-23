# Palm Metric — Stage 04N.2.4 Cross-App Integration Report

**Date:** 2026-11-26T10:06:00Z  
**Stage:** `04N.2.4 — Customer Archive Restoration, Contract Alignment & Release Rebuild`  
**Test File:** `/scripts/stage04n24.crossapp.test.ts` (`8 / 8` PASS, `0` failures)

---

## 1. Cross-App Contract Reconciliation Summary

| Contract Surface | Customer Implementation | Admin Implementation | Alignment Status |
| :--- | :--- | :--- | :---: |
| **Order Statuses** | `pending_review`, `reviewing` (`in_review`/`under_review` normalized), `verified`, `order_created` (`approved` normalized), `rejected` (`cancelled`/`canceled` normalized) | `pending_review`, `reviewing` (`in_review`/`under_review` normalized), `verified`, `order_created` (`approved` normalized), `rejected` (`cancelled`/`canceled` normalized) | **CONVERGED** |
| **Identifiers & References** | `requestId`, `requestReference` (`REQ-...`), `orderId` (`ord_<requestId>`), `orderNumber` (`PM-XXXXXX`), `sourceRequestId`, `idempotencyKey` | `requestId`, `requestReference` (`REQ-...`), `orderId` (`ord_<requestId>`), `orderNumber` (`PM-XXXXXX`), `sourceRequestId`, `idempotencyKey` | **CONVERGED** |
| **Audit Subcollection Path** | `/orderRequests/{requestId}/auditLogs/{auditId}` | `/orderRequests/{requestId}/auditLogs/{auditId}` | **CONVERGED** |
| **Authoritative Halala Pricing** | `sarToHalalas` / `halalasToSar` + optional `/settings/pricing` (`percent` / `fixed` discount & tax; zero when unconfigured) + emits `totalSar` & `totalBillSar` | `sarToHalalasStrict` / `halalasToSar` + optional `/settings/pricing` (`percent` / `fixed` discount & tax; zero when unconfigured) + emits `totalSar` & `totalBillSar` | **CONVERGED** |
| **Item Quantity Bound** | Integer `1..99` (Spark rules & client validation) | Integer `1..99` (`VALIDATION_LIMITS.orderRequest.maxQuantityPerItem = 99`) | **CONVERGED** |
| **Order Pickup & Payment** | `orderType: 'pickup'`, `currency: 'SAR'`, WhatsApp `966506439172` | `orderType: 'pickup'`, `currency: 'SAR'`, `paymentMethod: 'pay_on_pickup'`, `paymentStatus: 'unpaid'` | **CONVERGED** |

---

## 2. True Cross-App Simulation Execution (`stage04n24.crossapp.test.ts`)
`scripts/stage04n24.crossapp.test.ts` dynamically loads BOTH live codebases (Customer `src/lib/*` + Admin `src/lib/orderRequests.ts`) against a shared in-memory Firestore + Spark Rules validator (`CrossAppSparkHarness`) and verified **8 / 8** end-to-end integration tests:
1. Byte-for-byte parity of `firestore.spark.rules` & `firebase-blueprint.json`, with untouched `firestore.rules`.
2. Full 12-step happy path: Customer creates zero-price request (`REQ-...`, `pickupWindow`) -> Admin `normalizeOrderRequest` -> `startOrderRequestReview` -> `verifyOrderRequest` (`44` SAR exact match with Customer pricing engine) -> `approveAndPromoteOrderRequest` (`PM-XXXXXX` reservation + atomic stock decrement `10 -> 8` + nested audit logs) -> Customer reads promoted request, official `/orders` doc, and formats WhatsApp `966506439172` summaries.
3. Pricing parity with active `settings/pricing` (`10%` VIP discount + `15%` VAT on `30.00 SAR` = `3,000 - 300 + 405 = 3,105 halalas = 31.05 SAR`) matching identically between Customer & Admin engines.
4. Reverse parity: Customer's `adminOrderRequests` writes Spark-valid documents cleanly normalized by Admin's `normalizeOrderRequest`.
5. Concurrency & idempotency: simultaneous `Promise.all` approvals produce strictly `1` `/orders` document and deduct stock strictly once.
6. Split-line SKU oversell (`2 + 2 = 4 > stockQuantity 3`) aborts atomically with `0` orders created and untouched inventory.
7. Spark negative security boundaries: tampered client `totalBill`, anonymous/unverified admin attempts, and `rejected -> approve` transitions all fail closed.
8. Legacy status normalization parity (`in_review`/`under_review -> reviewing`, `cancelled -> rejected`).
