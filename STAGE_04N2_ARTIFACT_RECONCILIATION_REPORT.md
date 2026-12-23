# Palm Metric — Stage 04N.2 Canonical Artifact Reconciliation Report

**Report Date:** 2026-11-25T07:58:35Z  
**Customer Repository:** `https://github.com/tashflow/Palm-Metric` (upstream HEAD `9f265ab`, local Stage 04N.2 baseline)  
**Admin Repository:** `https://github.com/tashflow/palm-metric-admin-` (upstream HEAD `54e5453`, local reconciled Stage 04N.2 baseline)  
**Firebase Project:** `palm-metric-app` · **Firestore Database:** `(default)`

---

## 1. Authoritative Stage 04N.2 Release Baseline

| Application | Canonical Archive | Files | Size (Bytes) | Archive SHA-256 | Content Digest |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **Customer App** | `palm-metric-stage04n2-customer.zip` | 134 | 28,131,159 | `a70474bd2f2509ba656a17dd1745a7d9db17f0a53e36d3a7bcfee389d3854393` | `fe00c1051789727561e384173dc79e855b1928d817308ff8c2248ff6c62d65e0` |
| **Admin App** | `palm-metric-stage04n2-admin.zip` | 64 | 1,843,328 | `69e7af5e5f00e4546ac88e389aca5e7c2c60db4973f859cc0c5d7402df7e9708` | `dda1c85acbefc133329041e32f4c40498cc7fee0f4c0323dc194af00a45ff588` |

Independent extraction verification (`/tmp/verify_04n2_cust` and `/tmp/verify_04n2_adm`) confirmed **0 differences** against their source directories (`diff -rq`), verified `.env.example` presence in both archives, verified `node_modules/` and secret `.env*` files are excluded, and verified both TypeScript compilation and Vite production builds directly from the extracted trees.

---

## 2. Historical Archive & Discrepancy Reconciliation

### 2.1 Why Earlier Archive Sizes and Checksums Varied
| Archive | Files | Size (Bytes) | ZIP SHA-256 | Content Digest | Root Cause of Difference |
| :--- | :---: | :---: | :--- | :--- | :--- |
| `palm-metric-stage04l-runnable.zip` | 96 | 28,448,951 | `86649b88ea4db52633a9194d6e6ed7b1c3c6c340e36dde504731c25dc8c2fc55` | `d72f4a93...808fe` | Stage 04L baseline (included `.env.example`) |
| `palm-metric-stage04l1-runnable.zip` | 98 | 28,469,037 | `d59101b4aaff311d2b711676a100c09e32bb118b9630125dc6ef7380828c27af` | `6bc5a739...87ff0` | Stage 04L.1 hardening baseline (included `.env.example`) |
| `palm-metric-stage04m2-customer.zip` | 108 | 28,104,548 | `7fe31a280e09f8bd2d2d2d6d182e6c5cffa57a261f96640f7d3c8b6161b3211c` | `227bc5ac...7b1dc` | Packaged workspace root with Stage 04M.2 reports; `startsWith('.env')` omitted `.env.example` |
| `palm-metric-stage04n-customer.zip` | 124 | 28,123,290 | `1786155e08111555d299d2f52e4ea4ebf94a9d323b2d7d306de6bae257f1591b` | `35c916c5...3119d` | Accumulated Stage 04M2/04N reports + `stage04n.test.ts` + `build-04n-archives.mjs` |
| `palm-metric-stage04n1-customer.zip` | 125 | 28,124,612 | `f758ca6aa43945aadafef6f8517703e07cb6cd349a365f41e2f251932a815f74` | `6589c8de...9640d` | Added `build-04n1-archives.mjs`; still omitted `.env.example` |
| `palm-metric-stage04m2-admin.zip` | 63 | 1,847,487 | `7028713d5c6fcf2fc6187156a068c1e0f1b340a3364c73085c428d469cb1df4e` | `8d0855aa...983e` | Built from `/tmp/stage04m2/admin` before container reset; omitted `.env.example` |
| `palm-metric-stage04n-admin.zip` | 63 | 1,847,487 | `8f2acbe38e7798206209c74aca983dc058cf8566e24a430282722e42d785ed9a` | `8d0855aa...983e` | Identical file contents to `04m2-admin.zip`; outer ZIP SHA changed due to re-extraction directory mtimes |
| `palm-metric-stage04n1-admin.zip` | 63 | 1,847,487 | `8f2acbe38e7798206209c74aca983dc058cf8566e24a430282722e42d785ed9a` | `8d0855aa...983e` | Byte-for-byte identical to `palm-metric-stage04n-admin.zip` |

### 2.2 Critical Deficiencies Found & Resolved in Prior Stage 04N / 04N.1 Artifacts
Independent extraction and execution of `palm-metric-stage04n1-admin.zip` uncovered genuine broken contracts that `STAGE_04N1_ADMIN_BUILD_REPORT.md` failed to disclose:
1. **`FIRESTORE_RULES_TEXT` Regression**: Stage 04M.2 overwrote Admin `src/lib/firestoreRulesText.ts` with `firestore.spark.rules`, breaking `src/lib/productCustomizations.test.ts` (9 pass, 1 fail). Restored `src/lib/firestoreRulesText.ts` to match `firestore.rules`.
2. **Half-Applied Admin Spark Integration**: `palm-metric-stage04n1-admin.zip` included Stage 04M.2's `firestore.spark.rules` and `firebase-blueprint.json` while leaving Admin's TypeScript source (`orderRequests.ts`, `AuthContext.tsx`, `AdminAccessModal.tsx`, `adminAllowlist.ts`, `OrderRequestsView.tsx`, `CustomerStorefrontPreview.tsx`) and `scripts/stage04l.test.ts` at upstream `54e5453` (`14 pass, 4 fail`). Reconciled Admin source cleanly against `firestore.spark.rules` without modifying Customer business logic or weakening any tests:
   - Aligned `adminAllowlist.ts` and `AuthContext.tsx` with all 4 emails and 2 UIDs, removing unverified-email bypasses.
   - Converted `AdminAccessModal.tsx` to read-only registry viewing (matching `allow create, update, delete: if false;` on `/admins/{adminId}`).
   - Aligned `orderRequests.ts` and `authoritativePricing.ts` to Spark schema (`reviewing`, `verifiedTotalSar`, `totalBillSar`, `sourceRequestId`, `paymentMethod: 'pay_on_pickup'`, `paymentStatus: 'unpaid'`, `/orderNumbers/{orderNumber}` claim, `/orderRequestAuditLogs/{auditId}`, atomic `/menu` stock deduction, and zero-price `createCustomerOrderRequest`).
   - Restored `.env.example` into both `palm-metric-stage04n2-customer.zip` and `palm-metric-stage04n2-admin.zip` (while continuing to exclude any secret `.env*` files).
3. **Node Exit Hang on 3 Customer Test Scripts**: `stage04m.test.ts`, `stage04m2.customer.test.ts`, and `stage04n.test.ts` imported `firebase.ts` (which calls `void testConnection()` on load) without calling `process.exit(failed > 0 ? 1 : 0)`. Added explicit exit codes matching `stage04l.test.ts` and `stage04l1.test.ts`.
4. **Historical Archive Preservation**: All prior Stage `04L`, `04L.1`, `04M.2`, `04N`, and `04N.1` ZIPs remain untouched in `/app/applet/` as rollback checkpoints.
