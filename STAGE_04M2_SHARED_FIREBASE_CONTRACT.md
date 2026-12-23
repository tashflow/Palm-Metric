# Palm Metric — Stage 04M.2 Shared Firebase Contract

## 1. Environment & Core Identifiers
- **Firebase Project**: `palm-metric-app`
- **Firestore Database**: `(default)`
- **Currency**: `SAR` (Halala-exact integer arithmetic representation)
- **Fulfillment Mode**: `pickup` only
- **WhatsApp Number**: `966506439172`

## 2. Shared Firestore Collections & Schemas
- **/orderRequests/{requestId}**:
  - Customer creates unpriced document (`status: 'pending_review'`, zero prices/totals, `customerUid == request.auth.uid`, `requestSource in ['customer-app-spark', 'palm-metric-customer-preview']`).
  - Admin reviews, verifies pricing, approves/promotes, or rejects with mandatory reason.
- **/orders/{orderId}**:
  - Promoted canonical pickup orders (`ord_<requestId>`) created exclusively by verified admin transactions in Spark mode (`sourceRequestId`, `paymentMethod: 'pay_on_pickup'`, `paymentStatus: 'unpaid'`). Customers read/list only where `customerUid == request.auth.uid`.
- **/orderNumbers/{orderNumber}**:
  - Atomic uniqueness index (`PM-XXXXXX`) guaranteeing zero collision during promotions (`allow create: if isAdmin() && isValidOrderNumberClaim(...)`).
- **/orderRequestAuditLogs/{auditId}**:
  - Top-level append-only immutable audit trail recording admin review, verification, promotion, and rejection actions.
- **/admins/{adminId}**:
  - Strictly immutable administrator registry documents (client write disabled; managed via Firebase Console / Admin SDK).
- **/menu/{itemId}**:
  - Product catalog supporting Admin CRUD and atomic stock deduction (`stockQuantity`, `stockCount`, `inStock`).
- **/productCustomizations/{productId}**:
  - Per-product customization groups and options.
- **/settings/coffeeOptions**:
  - Global milk selection and hot/cold configuration settings.

## 3. Security Boundary & Spark Limitation Note
Because Firebase Spark Plan cannot run Cloud Functions or Admin SDK triggers automatically, Firestore Security Rules and trusted Admin client transactions enforce order request submission boundaries, PII isolation, and atomic inventory deduction. Pricing and inventory computations rely on trusted Admin client execution. Production `firestore.rules` remain untouched.
