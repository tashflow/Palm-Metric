# Palm Metric — Stage 04N.2.6 Final Acceptance Report

**Date:** 2026-11-27T16:38:30Z  
**Stage:** `04N.2.6 — Customer Workspace Identity Recovery & Standalone Release Verification`  
**Target:** Palm Metric Customer App (`/app/applet`)  
**Mode:** Strict Read-Only Investigation and Verification (`0` source, rule, dependency, or archive modifications)

---

## 1. Key Findings & Evidence Summary

1. **Identity A Recovered & Verified:**
   - `/app/applet/palm-metric-stage04n24-customer.zip` (`143` files, `28,158,125` bytes, SHA-256 `f98e56463fb29a00a78eb1b58dcc915dfa7394da65878fc93e6fc56b310dec88`, `sha256sum -c`: `OK`) is present in the Customer App workspace and matches `/app/applet` across all `143` files with `0` byte mismatches (`diff -rq`: `0` differences).
   - Identity B (`108` files, `28,099,225` bytes, `d01917c4...`) does not exist in this container.
2. **Customer Source & Contract Verification:**
   - Runtime Firebase config (`src/lib/firebase.ts`) targets `palm-metric-app` and `(default)` Firestore.
   - All 8 Stage `04N.2.4` contracts (`reviewing`, legacy `under_review`/`in_review` normalization, `requestReference`, immutable `sourceRequestId`, `verifiedPricing.totalSar` + `totalBillSar`, Admin UID/email allowlist parity, nested `/orderRequests/{requestId}/auditLogs/{logId}`, and atomic inventory deduction) are verified present.
3. **Clean Customer Build & Standalone Test Execution (`/app/applet`):**
   - `npx tsc --noEmit`: **PASS** (exit `0`).
   - `npx vite build --outDir /tmp/stage04n26_clean_dist`: **PASS** (exit `0`, `2,131` modules).
   - `node scripts/audit-rules.mjs`: **PASS** (exit `0`).
   - Standalone Customer TypeScript suites (`7` suites): **81 / 81 PASS** (`82 / 82` including `audit-rules.mjs`).
4. **Documented Non-Production Limitations:**
   - Extracted archive `/tmp/stage04n26_extract_cust` excludes `node_modules/` and `package-lock.json` (`bun.lock` + `package.json` included), so running `tsc --noEmit`, `vite build`, and TypeScript test suites from the extracted archive requires `bun install` / `npm install` (or linking Customer `/app/applet/node_modules`, with which all `82 / 82` standalone checks, `tsc`, and `vite build` pass identically).
   - Cross-app harness `scripts/stage04n24.crossapp.test.ts` requires the external Admin workspace (`PALM_ADMIN_DIR`) with `firebase` resolved and therefore fails with `ERR_MODULE_NOT_FOUND` under strict standalone Customer-only constraints.
   - Live Firebase Emulator runtime execution remains **`BLOCKED — NO_JAVA`** (`java: not found`, `firebase-tools` `15.36.0`).

---

## 2. Final Verdict
- **Stage 04N.2.6 Verdict:** **`PASS WITH LIMITATIONS`**
- **Release Readiness Statement:** Identity A (`palm-metric-stage04n24-customer.zip`) is recovered, checksum-verified, byte-identical to `/app/applet`, and independently passes clean Customer TypeScript compilation, Vite bundling, static rules auditing, and all 81 standalone Customer automated tests. Stage `04O` may proceed once the cross-app Admin dependency and Java-enabled Firebase Emulator verification are acknowledged/addressed.
