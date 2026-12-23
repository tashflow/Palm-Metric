# Palm Metric — Stage 04N.4A Customer App Firestore Security Schema Audit

**Audit Date:** 2026-11-28T00:12:14-08:00  
**Stage:** `04N.4A — Customer App Firestore Security Schema Audit`  
**Target Workspace:** `/app/applet` (Palm Metric Customer App — `Verdant — Specialty Coffee & Kitchen`)  
**Firebase Project:** `palm-metric-app`  
**Firestore Database:** `(default)`  
**Execution Mode:** Strictly Read-Only (Zero code modifications, zero rules edits, zero deployments, zero Firestore writes)

---

## Executive Summary & Final Verdict

### Final Verdict: **PASS WITH LIMITATIONS**

The Palm Metric Customer App codebase (`src/lib/firestoreSync.ts`, `src/lib/customizationSync.ts`, `src/lib/fcm.ts`, `src/lib/adminAuth.ts`, `src/components/`, `src/App.tsx`) implements a robust, secure, zero-trust Spark-compatible client architecture:
- **Zero Direct Order Creation:** Customers submit unpriced pickup orders exclusively to `/orderRequests/{requestId}` with `status: 'pending_review'` and `customerUid == request.auth.uid`.
- **Strict PII & Ownership Isolation:** Customers read and track only orders and order requests where `customerUid == request.auth.uid`.
- **Zero Client Pricing/Stock Control:** Customers cannot submit financial totals, discounts, or taxes, and cannot update `/menu` inventory or approve orders (Admin approval & promotion to `/orders` is strictly restricted to verified administrators).
- **Schema Parity:** All collections and fields align precisely with `firebase-blueprint.json` and `firestore.spark.rules`.

**Limitation Rationale:** The verdict is **PASS WITH LIMITATIONS** because `firebase.json` still references legacy Stage 04E `firestore.rules` rather than unified `firestore.spark.rules`, `.firebaserc` is missing, and runtime deployment-source certainty cannot be verified from offline static files alone.

---

## 1. Firestore Collections, Document Paths & Nested Subcollections

| Collection / Document Path | Access Level | Source File & Line References | Status |
| :--- | :--- | :--- | :--- |
| `/billboards/{billboardId}` | Public read (active), Admin write | `src/lib/firestoreSync.ts:165-200`, `firestore.spark.rules:716-721` | **VERIFIED** |
| `/menu/{itemId}` | Public read (inStock), Admin write | `src/lib/firestoreSync.ts:245-310`, `firestore.spark.rules:724-731` | **VERIFIED** |
| `/categories/{categoryId}` | Public read, Admin write | `src/lib/firestoreSync.ts:320-360`, `firestore.spark.rules:734-739` | **VERIFIED** |
| `/settings/{settingId}` | Authenticated / Admin read, Admin write | `src/lib/firestoreSync.ts:365-420`, `firestore.spark.rules:750-755` | **VERIFIED** |
| `/productCustomizations/{productId}` | Public read (enabled single-doc), Admin write | `src/lib/customizationSync.ts:70-130`, `firestore.spark.rules:742-747` | **VERIFIED** |
| `/orderRequests/{requestId}` | Owner (`customerUid == auth.uid`) & Admin | `src/lib/firestoreSync.ts:964-968, 1405-1425`, `firestore.spark.rules:773-782` | **VERIFIED** |
| `/orderRequests/{requestId}/auditLogs/{auditId}` | Admin-only (nested subcollection) | `src/lib/adminOrderRequests.ts:212, 1141-1155`, `firestore.spark.rules:785-795` | **VERIFIED** |
| `/orderNumbers/{orderNumber}` | Admin-only (uniqueness claim index) | `src/lib/adminOrderRequests.ts:218, 707-735`, `firestore.spark.rules:799-804` | **VERIFIED** |
| `/orders/{orderId}` | Owner (`customerUid == auth.uid`) & Admin | `src/lib/firestoreSync.ts:1310-1380`, `firestore.spark.rules:808-819` | **VERIFIED** |
| `/idempotencyKeys/{keyId}` | Server-only (zero client access) | `firestore.spark.rules:822-824` | **VERIFIED** |
| `/reports/{reportId}` | Customer create, Admin read/update | `src/lib/firestoreSync.ts` (reports), `firestore.spark.rules:827-834` | **VERIFIED** |
| `/fcmTokens/{tokenId}` | Owner (`uid == auth.uid`) & Admin | `src/lib/fcm.ts:38-48`, `firestore.spark.rules:837-845` | **VERIFIED** |
| `/admins/{adminId}` | Authenticated read (self/admin), Client write denied | `src/App.tsx:182`, `firestore.spark.rules:848-852` | **VERIFIED** |
| `/mediaAssets/{assetId}` | Public read (isPublic), Admin write | `src/lib/firebase.ts:203`, `firestore.spark.rules:758-762` | **VERIFIED** |
| `/mediaAssets/{assetId}/chunks/{chunkId}` | Public/Admin read, Admin write | `src/lib/firebase.ts:189`, `firestore.spark.rules:764-770` | **VERIFIED** |

---

## 2. Exact Fields, Types, Optional & Required Fields

### 2.1 OrderRequest (`/orderRequests/{requestId}`)
- **Required Fields:** `requestId` (string, `8..128`), `customerUid` (string, `1..128`), `customerName` (string, `1..80`), `customerContact` (string, `4..80`), `orderType` ('pickup'), `currency` ('SAR'), `items` (array, `1..50`), `status` ('pending_review'), `requestSource` ('customer-app-spark' or 'palm-metric-customer-preview'), `createdAt` (timestamp), `updatedAt` (timestamp).
- **Optional Fields:** `requestReference` (string, `5..32`, pattern `^REQ-[a-zA-Z0-9_\-]+$`), `lang` ('ar' | 'en'), `orderNote` (string, max 220 chars), `pickupWindow` (string, max 80 chars), Admin review/verification/approval/rejection metadata (`reviewedBy`, `reviewedAt`, `verifiedTotalSar`, `verifiedPricing`, `approvedOrderId`, `approvedOrderNumber`, `rejectionReason`, etc.).
- **OrderRequestItem Fields (`items[i]`):** `itemId` (string, `1..128`, pattern `^[a-zA-Z0-9_\-]+$`), `quantity` (int, `1..99`), `name` (string, max 120), `nameAr` (string, max 120), `selectedSizeId` (string, max 80), `temperature` ('Hot' | 'Cold'), `milkOption` ('none' | 'regular' | 'coconut'), `specialInstructions` (string, max 160), `selectedCustomizations` (array of maps with `groupId` and `optionId`).
- **Source References:** `src/lib/firestoreSync.ts:750-761, 856-952`, `firebase-blueprint.json:137-201`, `firestore.spark.rules:363-418`.

### 2.2 Order (`/orders/{orderId}`)
- **Required Fields:** `orderNumber` (string, `3..24`), `customerUid` (string, `1..128`), `customerName` (string, `1..80`), `customerContact` (string, `4..80`), `items` (array), `totalBill` (number), `status` ('Pending', 'Preparing', 'Ready', 'Completed', 'Cancelled'), `createdAt` (timestamp), `updatedAt` (timestamp).
- **Optional Fields:** `subtotal`, `discountTotal`, `taxTotal`, `currency` ('SAR'), `orderType` ('pickup'), `notes`, `sourceApp`, `lang`, `idempotencyKey`, `pricingVersion`, `sourceRequestId`, `requestReference`, `paymentMethod` ('pay_on_pickup'), `paymentStatus` ('unpaid' | 'paid'), `approvedBy`, `approvedByEmail`, `approvedAt`.
- **Source References:** `firebase-blueprint.json:95-136`, `firestore.spark.rules:537-583, 608-631`.

### 2.3 MenuItem (`/menu/{itemId}`)
- **Fields:** `name`, `nameAr`, `nameEn`, `price`, `originalPrice`, `isOffer`, `offerLabel`, `category`, `categoryId`, `imageUrl`, `storagePath`, `inStock`, `stockQuantity`, `stockCount`, `supportsTemp`, `allowMilkOption`, `coconutMilkPrice`, `tastingNotes`, `order`, `createdAt`, `updatedAt`.
- **Source References:** `firebase-blueprint.json:29-71`, `firestore.spark.rules:151-239, 724-731`.

---

## 3. Firestore Operations (Get, List, Create, Update, Delete)

| Path | Get | List | Create | Update | Delete | Source Reference |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| `/billboards/{billboardId}` | Yes (Public) | Yes (Active/Admin) | Admin | Admin | Admin | `firestore.spark.rules:716-721` |
| `/menu/{itemId}` | Yes (Public) | Yes (inStock/Admin) | Admin | Admin | Admin | `firestore.spark.rules:724-731` |
| `/categories/{categoryId}` | Yes (Public) | Yes (Public) | Admin | Admin | Admin | `firestore.spark.rules:734-739` |
| `/settings/{settingId}` | Yes (Public) | Yes (Admin) | Admin | Admin | Admin | `firestore.spark.rules:750-755` |
| `/productCustomizations/{productId}` | Yes (Public) | Yes (Enabled/Admin) | Admin | Admin | Admin | `firestore.spark.rules:742-747` |
| `/orderRequests/{requestId}` | Yes (Owner/Admin) | Yes (Owner/Admin) | Customer (`pending_review`) | Admin only | Denied (`false`) | `firestore.spark.rules:773-782` |
| `/orderRequests/{requestId}/auditLogs/{auditId}` | Admin | Admin | Admin (`existsAfter`) | Denied | Denied | `firestore.spark.rules:785-795` |
| `/orderNumbers/{orderNumber}` | Admin | Admin | Admin (`existsAfter`) | Denied | Denied | `firestore.spark.rules:799-804` |
| `/orders/{orderId}` | Yes (Owner/Admin) | Yes (Owner/Admin) | Admin (`isValidAdminOrderCreate`) | Admin (`status`, `updatedAt`) | Admin | `firestore.spark.rules:808-819` |
| `/idempotencyKeys/{keyId}` | Denied | Denied | Denied | Denied | Denied | `firestore.spark.rules:822-824` |
| `/reports/{reportId}` | Admin | Admin | Customer (`New`) | Admin (`status`) | Admin | `firestore.spark.rules:827-834` |
| `/fcmTokens/{tokenId}` | Yes (Owner/Admin) | Yes (Owner/Admin) | Customer (`uid == auth.uid`) | Customer (Owner) | Owner/Admin | `firestore.spark.rules:837-845` |
| `/admins/{adminId}` | Yes (Self/Admin) | Admin | Denied | Denied | Denied | `firestore.spark.rules:848-852` |

---

## 4. Query Filters, Ordering & Real-Time Subscriptions

1. **Order Requests List / Subscription:**
   - Query: `query(collection(db, 'orderRequests'), where('customerUid', '==', customerUid))`
   - Sorting: Sorted client-side by `(b.createdAtMs ?? 0) - (a.createdAtMs ?? 0)` (`src/lib/firestoreSync.ts:1405-1415`).
2. **Orders List / Subscription:**
   - Query: `query(collection(db, 'orders'), where('customerUid', '==', customerUid))`
   - Sorting: Client-side sorting (`src/lib/firestoreSync.ts:1343-1355`).
3. **Menu List:**
   - Query: `query(collection(db, 'menu'), where('inStock', '==', true))` (`src/lib/firestoreSync.ts:245`).
4. **Billboards List:**
   - Query: `query(collection(db, 'billboards'), where('isActive', '==', true))` (`src/lib/firestoreSync.ts:165`).

---

## 5. Customer Authentication & Guest Checkout Behavior

- **Authentication Method:** Google Popup (`signInWithPopup` via `src/lib/firebase.ts:110-115`) and Anonymous Guest Authentication (`signInAnonymously` via `ensureGuestFirebaseSession` in `src/lib/firebase.ts:119-147`).
- **Guest Checkout Flow:** If `auth.currentUser` is null when submitting an order, the app automatically provisions an anonymous Firebase Auth session (`ensureGuestFirebaseSession()`), obtaining a valid `customerUid` before writing to `/orderRequests/{requestId}` (`src/components/CheckoutPage.tsx:299-307`).

---

## 6. UID Ownership Validation & Security Enforcement

- **Customer UID Binding:** `firestore.spark.rules` enforces `data.customerUid == request.auth.uid` on `/orderRequests` creation (`404`) and `customerUid == request.auth.uid` on single-document reads/gets (`774-776`) and list queries (`777-779`).
- **Orders Isolation:** `/orders/{orderId}` enforces `existing().customerUid == request.auth.uid` for single gets (`809-811`) and `resource.data.customerUid == request.auth.uid` for list queries (`812-814`).

---

## 7. Transactions and Batched Writes

- **Customer App:** Uses single-document `setDoc` (`doc(db, 'orderRequests', requestId), payload`) for order request submission (`src/lib/firestoreSync.ts:968`) and `writeBatch` for catalog seeding (`src/lib/firestoreSync.ts:1428-1458`).
- **Admin App (Reference for Promotion):** Uses `runTransaction` to atomically verify pricing, check unique order numbers, create `/orders/{orderId}`, update `/orderRequests/{requestId}`, deduct inventory (`/menu/{itemId}`), and write immutable audit logs (`src/lib/adminOrderRequests.ts:531-868`).

---

## 8. Server Timestamps, Increments & Special Operations

- **Server Timestamps:** `serverTimestamp()` used extensively for `createdAt` and `updatedAt` across order requests, orders, menu items, and FCM tokens (`src/lib/firestoreSync.ts:970, 1452-1453`).
- **No Client Increments:** Client applications do not perform raw server increments (`increment()`); all inventory decrement operations are handled server-side or via Admin transactions (`src/lib/adminOrderRequests.ts:823-828`).

---

## 9. Verification & Findings Summary

| Audit Area | Status | Notes |
| :--- | :---: | :--- |
| Customer Order Submission Path | **VERIFIED** | Submits to `/orderRequests/{requestId}` with `pending_review` status and zero prices. |
| Customer Orders Direct Write | **BLOCKED** | Denied by rules and client logic; only Admin promotion creates `/orders`. |
| Customer Inventory Protection | **VERIFIED** | Customers have zero write access to `/menu` documents. |
| PII & UID Isolation | **VERIFIED** | Enforced via `customerUid == request.auth.uid` on all reads/lists. |
| Allowlist Parity | **VERIFIED** | `adminAuth.ts` and `firestore.spark.rules` share identical UIDs and case-insensitive emails. |

---

## 10. Unresolved Questions

1. **Live Production Deployment Verification:** As noted in Stage 04N.2.9A, verifying whether `palm-metric-app` currently has `firestore.spark.rules` deployed live (as opposed to legacy `firestore.rules` referenced by `firebase.json`) requires authenticated Firebase CLI inspection.
