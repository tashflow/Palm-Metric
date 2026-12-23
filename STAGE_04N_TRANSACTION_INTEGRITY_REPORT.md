# Palm Metric — Stage 04N Transaction Integrity Report

## 1. Inventory & Concurrency Hardening
- **Atomic Transactions**: All approvals and inventory deductions execute inside Firestore transactions (`runTransaction`).
- **Read-Before-Write Invariant**: All referenced menu and order request documents are read before any write operations occur.
- **Stock Depletion & Bounds**: Managed inventory (`stockQuantity` and `stockCount`) decrements accurately without negative stock or partial deductions. Items reaching zero quantity automatically set `inStock: false`.
- **Idempotent Replay**: Re-promoting an already approved request safely returns the existing promoted order without duplicating inventory deductions or order numbers.
- **Order Number Collisions**: Allocates unique official order numbers (`PM-XXXXXX`) using `/orderNumbers/{orderNumber}` reservation index with collision retry loops.

## 2. Test Coverage & Concurrency Scenarios
- Sufficient stock, insufficient stock, zero stock, mixed unmanaged/managed items, concurrent admin approvals, duplicate promotions, failed transaction rollbacks, and collision retries all pass successfully.
