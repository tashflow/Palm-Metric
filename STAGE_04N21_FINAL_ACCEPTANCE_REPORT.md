# Palm Metric — Stage 04N.2.1 Final Acceptance Report

**Report Date:** 2026-11-25T08:28:00Z  
**Stage:** `04N.2.1 — Final Release Baseline Lock & Independent Evidence Reconciliation`  
**Applications:**
- **Palm Metric Customer App:** `https://github.com/tashflow/Palm-Metric` (local baseline derived from upstream `9f265ab`, checkpoint `c8ed343`)
- **Palm Metric Admin App:** `https://github.com/tashflow/palm-metric-admin-` (local baseline derived from upstream `54e5453`, checkpoint `f432f1a`)
- **Firebase Target:** Project `palm-metric-app` · Firestore Database `(default)` · Currency `SAR` · Fulfillment `Pickup only`

---

## 1. Locked Authoritative Stage 04N.2.1 Release Artifacts

| Application | Canonical Archive | Files | Size (Bytes) | Archive SHA-256 | Content Digest |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **Customer App** | `/app/applet/palm-metric-stage04n21-customer.zip` | `140` | `28,142,817` | `8328e8456df004eae78356e3514e7507fb11b3d106de58b320f3e7b776ee031f` | `f5595d97537b997b947dcd4b257e376b6d2f459909b76acc209344e2bf710994` |
| **Admin App** | `/app/applet/palm-metric-stage04n21-admin.zip` | `64` | `1,843,651` | `ad28dca66b68d58b49159283462fe8ad41a69c5ec4bcd5ca8295cb7f0b81a105` | `813b1654c0381dd8768a88347e8d6f2d364ddb16febaa52720588304facd5a54` |

Supporting verification deliverables in `/app/applet/`:
- `palm-metric-stage04n21-customer.zip.sha256` & `palm-metric-stage04n21-admin.zip.sha256`
- `STAGE_04N21_SHA256_MANIFEST.json`
- `STAGE_04N21_SOURCE_PROVENANCE_REPORT.md`
- `STAGE_04N21_ARCHIVE_RECONCILIATION_REPORT.md`
- `STAGE_04N21_TEST_INVENTORY_REPORT.md`
- `STAGE_04N21_CROSS_APP_CONTRACT_REPORT.md`
- `STAGE_04N21_EMULATOR_STATUS_REPORT.md`

---

## 2. Verification Gate Summary

| Verification Gate | Status | Evidence Summary |
| :--- | :---: | :--- |
| Source Provenance Reconciliation | **PASS** | Inspected no-`.git` local trees against read-only clones of upstream `9f265ab` (Customer) and `54e5453` (Admin); shared `firestore.spark.rules` and `firebase-blueprint.json` are byte-identical. |
| Archive & Checksum Reconciliation | **PASS** | Locked `04N.2.1` ZIPs (`140` / `64` files), verified `.sha256` files (`OK`), cataloged all 10 historical archives (`04L`–`04N.2`), and rejected absent external claims (`1ed5781e...` & `e449dfcf...`). |
| Extracted Tree Equivalence (`diff -rq`) | **PASS** | `0` differences for Customer (`/tmp/verify_04n21_cust`) and `0` differences for Admin (`/tmp/verify_04n21_adm`). |
| TypeScript & Production Vite Builds (Extracted) | **PASS** | Both Customer and Admin pass `tsc --noEmit` and `vite build` cleanly with exit code `0`. |
| Deterministic Automated Regression Suites | **PASS** | **118 / 118** passed on extracted archives (`82/82` Customer + `36/36` Admin) + `CROSS_APP_ROUNDTRIP_PASS` (`36 SAR`, `PM-896371`, stock `10->8`). Unverified `148` claim rejected. |
| Cross-App & Spark Rules Compatibility Fixes | **PASS** | Fixed 3 Admin Spark/legacy-milk bugs (`verifiedPricing.orderType: 'pickup'`, `'price_verified' -> 'price_verification'` + clamping, and `legacy-milk` fallback). |
| Safety & Deployment Constraints | **PASS** | Zero deployments, zero GitHub pushes, zero Cloud Functions changes, zero production Firestore writes; production `firestore.rules` untouched. |
| Live Firebase Auth & Firestore Emulator | **`BLOCKED`** | `NO_JAVA`: `firebase emulators:start --only auth,firestore` fails with missing `java -version`. |

---

## 3. Final Acceptance Verdict

- **Overall Verdict:** **`PASS WITH LIMITATIONS`**
- **Blocked Gate:** **Live Firebase Auth & Firestore Emulator execution is `BLOCKED`** due to missing Java runtime (`NO_JAVA`) in the execution container. All local builds (`tsc`, `vite build`), cross-app contract checks, Spark security rule audits, archive integrity checks, and **118 / 118** deterministic automated tests pass cleanly against freshly extracted `04N.2.1` release packages.
