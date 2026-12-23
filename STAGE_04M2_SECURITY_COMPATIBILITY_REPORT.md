# Palm Metric — Stage 04M.2 Security & Compatibility Report

## 1. Authentication & Authorization Hardening
- **Anonymous & Unverified Rejection**: Both applications strictly reject anonymous sessions and unverified email tokens for administrative operations.
- **Allowlist Consistency**: Allowlists in `adminAuth.ts`, `adminAllowlist.ts`, and `firestore.spark.rules` are fully synchronized across both repositories (`39H76y4E55g5yX2uY0lE5bQ3a393`, `jPgFPc8KbsXaPrdkyrbCQSFDMOP2` and all 4 admin emails).
- **Immutable `/admins/{uid}` Registry**: Client-side writes (`setDoc`/`deleteDoc`) to `/admins/{adminId}` are blocked by security rules (`allow create, update, delete: if false;`), resolving previous `AdminAccessModal` mutation conflicts.

## 2. PII Isolation & Data Integrity
- **Customer PII Security**: Customers read and list `/orders` and `/orderRequests` strictly where `customerUid == request.auth.uid`.
- **Atomic Inventory & Concurrency**: Admin approval transactions read all referenced menu documents before any writes, deduct stock atomically without double-deducting on idempotent replays, and mark items out of stock (`inStock: false`) when quantity reaches zero.
- **Terminal State Protections**: Once an order request is approved, promoted, or rejected, further modifications are strictly blocked by security rules and transaction safeguards.
- **Production Rules Safety**: Production `firestore.rules` remain untouched. Unified Stage 04M.2 Spark rules (`firestore.spark.rules`) and blueprint (`firebase-blueprint.json`) are maintained as local development artifacts.
