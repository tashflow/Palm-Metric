# Palm Metric — Stage 04N.2.6 Customer Source & Configuration Identity Report

**Date:** 2026-11-27T16:38:30Z  
**Stage:** `04N.2.6 — Customer Workspace Identity Recovery & Standalone Release Verification`  
**Workspace:** `/app/applet` (`Verdant — Specialty Coffee & Kitchen`, Customer App)

---

## 1. Firebase Project & Database Identity Verification

| File | Observed Configuration | Status |
| :--- | :--- | :---: |
| `src/lib/firebase.ts` (lines 24–42) | `projectId: 'palm-metric-app'`, `authDomain: 'palm-metric-app.firebaseapp.com'`, `appId: '1:522581928710:web:993ecee99d938707fc8c87'`, `getFirestore(app)` targeting `(default)` database | **VERIFIED** |
| `firebase.json` | Points `"firestore.rules"` to `"firestore.rules"` (production file untouched: SHA-256 `ae299eca53afd201328c7480e702619d534e8c41cdfd83e3e5a6a46b2baa260d`) | **UNTOUCHED** |
| `firestore.spark.rules` | Unified Spark local rules (`1174bdf179fefaaefd8469b6196644358002dc0d93bb81a93dc0ff8b8a9871c6`) | **MATCH** |
| `firebase-blueprint.json` | Unified Spark blueprint (`5a6778ca3984f2d374ff67a5e10f12c9cc745fe5906704503f165c0e6fb0d8c9`) | **MATCH** |
| `firebase-applet-config.json` | Unimported container metadata (`universal-nomad-kwpgt` / `ai-studio-d605dbc1-6b60-4f95-aa23-547f79d7d4d8`) — not referenced by `src/` | **UNTOUCHED** |

---

## 2. Verification of All Eight Stage 04N.2.4 Contracts in Customer Source (`/app/applet`)

| # | Contract Item | Verified Source Evidence | Status |
| :---: | :--- | :--- | :---: |
| 1 | Canonical intermediate order status `"reviewing"` | `src/lib/firestoreSync.ts:984`, `src/lib/adminOrderRequests.ts:366,382,397,405`, `firestore.spark.rules` | **PASS** |
| 2 | Legacy normalization of `"under_review"` & `"in_review"` | `src/lib/firestoreSync.ts:984` maps `'reviewing'`, `'under_review'`, and `'in_review'` -> `'reviewing'` | **PASS** |
| 3 | `"requestReference"` (`^REQ-[a-zA-Z0-9_-]+$`) | Generated in `src/lib/firestoreSync.ts` (`generateRequestReference`, lines 1156–1157), preserved across admin mutations in `src/lib/adminOrderRequests.ts` (`preserveExistingRequestCore`, `createAuditPayload`, `approveAndPromoteOrderRequest:780-781`), validated in `firestore.spark.rules:398,403` | **PASS** |
| 4 | Immutable `"sourceRequestId"` | Set and verified on `/orders` promotion & idempotent replay in `src/lib/adminOrderRequests.ts:589,594,601,644,654,779,943,947` and mapped in `src/lib/firestoreSync.ts:1283` | **PASS** |
| 5 | `"verifiedPricing.totalSar"` & `"totalBillSar"` | Emitted simultaneously in integer-halala pricing engine `src/lib/authoritativePricing.ts:807,816-817,949,962-963` (including optional `/settings/pricing`) and normalized in `src/lib/firestoreSync.ts` | **PASS** |
| 6 | Approved Admin UID & Email allowlist parity | `src/lib/adminAuth.ts:3-13` matches `firestore.spark.rules:61-75` verbatim: UIDs `['39H76y4E55g5yX2uY0lE5bQ3a393', 'jPgFPc8KbsXaPrdkyrbCQSFDMOP2']`; Emails `['palmmetric1@gmail.com', 'palmmatric1@gmail.com', 'tashfilartwork@gmail.com', 'tashflow26@gmail.com']` | **PASS** |
| 7 | Nested `"/orderRequests/{requestId}/auditLogs/{logId}"` | Written via `tx.set(doc(db, 'orderRequests', targetRequestId, 'auditLogs', auditId), auditDoc)` (`src/lib/adminOrderRequests.ts:212`), subscribed via `collection(db, 'orderRequests', cleanRequestId, 'auditLogs')` (`src/lib/adminOrderRequests.ts:1139-1141`), enforced in `firestore.spark.rules` (`match /auditLogs/{auditId}`) and `firebase-blueprint.json` | **PASS** |
| 8 | Authorized inventory deduction in approved transaction | Computed in `src/lib/authoritativePricing.ts` (`computeStockDeductionPlans`), deducted atomically in `src/lib/adminOrderRequests.ts:307,697,812,825-826` (`updateMenuDoc`), bounded in `firestore.spark.rules:160,210` | **PASS** |
