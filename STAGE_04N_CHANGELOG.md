# Palm Metric — Stage 04N Changelog

## [0.4.3-stage04n] - 2026-11-24
### Added
- Created dedicated Stage 04N test suite (`scripts/stage04n.test.ts`) covering Firestore security rules boundaries, zero-price customer request submission, authoritative pricing verification, atomic promotion, inventory concurrency, rejection flow, and legacy compatibility.
- Generated Stage 04N runnable distribution archives (`palm-metric-stage04n-customer.zip` and `palm-metric-stage04n-admin.zip`) with SHA-256 checksums and extraction verification.
- Comprehensive technical reports documenting Firestore rules execution, customer/admin E2E workflows, transaction integrity, security audits, and test reconciliation.

### Changed
- Reconciled historical test counts (documenting 69+ aggregated unit/contract assertions).
- Maintained production `firestore.rules` untouched while ensuring robust local execution of Spark rules (`firestore.spark.rules`).
