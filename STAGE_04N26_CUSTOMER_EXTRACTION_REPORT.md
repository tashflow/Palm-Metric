# Palm Metric — Stage 04N.2.6 Customer Archive Extraction Report

**Date:** 2026-11-27T16:38:30Z  
**Stage:** `04N.2.6 — Customer Workspace Identity Recovery & Standalone Release Verification`  
**Archive Extracted:** `/app/applet/palm-metric-stage04n24-customer.zip` (**Identity A**)  
**Extraction Directory:** `/tmp/stage04n26_extract_cust`

---

## 1. Archive Integrity & Content Comparison
- **Checksum Verification:** `sha256sum -c palm-metric-stage04n24-customer.zip.sha256` -> **`palm-metric-stage04n24-customer.zip: OK`** (`f98e56463fb29a00a78eb1b58dcc915dfa7394da65878fc93e6fc56b310dec88`).
- **Extracted File Count:** `143` files (`28,158,125` bytes archive size).
- **Byte-for-Byte Source Comparison:** Verified all `143` extracted files against both ZIP entries and `/app/applet` source files -> **`0` mismatches**. `diff -rq` against `/app/applet` (excluding `node_modules`, `dist`, `tmp`, `.git`, `.aistudio`, `.agents`, `.firebase`, `.github`, `*.zip`, `*.sha256`, `STAGE_04N2*`) -> **`0` differences**.

---

## 2. Standalone Dependency Availability & Extracted Execution Results

### 2.1 Strictly Isolated Extraction (No `node_modules` Linked)
The archive intentionally excludes `node_modules/` (`hasNodeModules: false`, `hasPackageLockJson: false`, `hasBunLock: true`, `hasPackageJson: true`), consistent with clean source release packaging.
- `node scripts/audit-rules.mjs` -> **EXIT `0`** (`PASS: Static security & schema audit passed for firestore.rules and firebase-blueprint.json.`).
- `npx --no-install tsc --noEmit` -> **EXIT `1`** (`npm error npx canceled due to missing packages and no YES option: ["tsc@2.0.4"]`) — expected in an uninstalled archive without running `bun install` / `npm install`.

### 2.2 Extracted Execution Using Customer Workspace `node_modules` (`ln -s /app/applet/node_modules /tmp/stage04n26_extract_cust/node_modules`)
| Command Executed Inside `/tmp/stage04n26_extract_cust` | Exit Code | Result |
| :--- | :---: | :--- |
| `npx tsc --noEmit` | `0` | **PASS** |
| `npx vite build --outDir /tmp/stage04n26_extract_dist` | `0` | **PASS** (`2,131` modules) |
| `node scripts/audit-rules.mjs` | `0` | **PASS** (`1 / 1`) |
| `npx tsx scripts/stage04d.test.ts` | `0` | **PASS** (`12 / 12`) |
| `npx tsx scripts/stage04k.test.ts` | `0` | **PASS** (`17 / 17`) |
| `npx tsx scripts/stage04l.test.ts` | `0` | **PASS** (`20 / 20`) |
| `npx tsx scripts/stage04l1.test.ts` | `0` | **PASS** (`12 / 12`) |
| `npx tsx scripts/stage04m.test.ts` | `0` | **PASS** (`8 / 8`) |
| `npx tsx scripts/stage04m2.customer.test.ts` | `0` | **PASS** (`6 / 6`) |
| `npx tsx scripts/stage04n.test.ts` | `0` | **PASS** (`6 / 6`) |
| `npx tsx scripts/stage04n24.crossapp.test.ts` (`PALM_ADMIN_DIR=/tmp/stage04n26_extract_adm`) | `1` | **FAILED** (`ERR_MODULE_NOT_FOUND: Cannot find package 'firebase' imported from /tmp/stage04n26_extract_adm/src/lib/orderRequests.ts` — extracted Admin dir intentionally has no `node_modules` under Customer-only constraints) |
