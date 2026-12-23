# Palm Metric — Stage 04N.1 Artifact Integrity & Evidence Audit Report

## 1. ZIP Integrity Investigation & Comparison
- **Customer Archive**: `palm-metric-stage04n1-customer.zip`
  - **File Count**: 125 files
  - **Size**: 28,124,612 bytes
  - **SHA-256 Checksum**: `f758ca6aa43945aadafef6f8517703e07cb6cd349a365f41e2f251932a815f74`
- **Admin Archive**: `palm-metric-stage04n1-admin.zip`
  - **File Count**: 63 files
  - **Size**: 1,847,487 bytes
  - **SHA-256 Checksum**: `8f2acbe38e7798206209c74aca983dc058cf8566e24a430282722e42d785ed9a`

## 2. Independent Extraction & Manifest Validation
- Both archives were extracted independently into `/tmp/audit_cust` and `/tmp/audit_adm`.
- Manifest comparison confirms:
  - **Customer ZIP** contains the complete Palm Metric Customer App source code, components (`CheckoutPage`, `OrderTrackerPage`, `MenuPage`), data assets, test suites, and Spark rules.
  - **Admin ZIP** contains the complete Palm Metric Admin App source code, dashboard views (`OrderRequestsView`, `LiveOrdersView`, `MenuManagerView`), authoritative pricing logic, and admin security rules.
  - Their file paths, sizes, and checksums are completely distinct and correct.
