# Palm Metric — Stage 04M.2 Changelog

## [0.4.2-stage04m2] - 2026-11-23
### Added
- Synchronized unified Stage 04M.2 Spark-compatible Firestore security rules (`firestore.spark.rules`) and blueprint (`firebase-blueprint.json`) across both Customer and Admin repositories.
- Implemented read-only allowlist and registry view in Admin `AdminAccessModal.tsx`, preventing client writes to immutable `/admins/{adminId}` documents.
- Standardized admin allowlist in Admin `adminAllowlist.ts` with all 4 bootstrapped admin emails and both system UIDs.
- Created runnable ZIP distribution archives (`palm-metric-stage04m2-customer.zip` and `palm-metric-stage04m2-admin.zip`) with SHA-256 checksums and extraction verification.
- Comprehensive integration reports, shared data contract documentation, and security/test verification reports.

### Changed
- Refactored Admin `AuthContext.tsx` to enforce strict fail-closed verification rejecting anonymous and unverified actors.
- Updated Admin authoritative pricing and order request management to support atomic managed inventory deduction, top-level `/orderRequestAuditLogs`, and `/orderNumbers/{orderNumber}` collision reservation.

### Security
- Maintained production `firestore.rules` untouched and undeployed.
- Enforced strict customer PII isolation and zero client price injection during order request creation.
