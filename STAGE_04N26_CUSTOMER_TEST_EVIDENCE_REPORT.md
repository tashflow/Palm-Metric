# Palm Metric — Stage 04N.2.6 Customer Test Evidence Report

**Date:** 2026-11-27T16:38:30Z  
**Stage:** `04N.2.6 — Customer Workspace Identity Recovery & Standalone Release Verification`  
**Working Directory:** `/app/applet`

---

## 1. Customer Standalone Suite Results (`82 / 82` Passed, `0` Failed)

| Suite / Command | Exit Code | Passed | Failed | Scope Verified |
| :--- | :---: | :---: | :---: | :--- |
| `npx tsx scripts/stage04d.test.ts` | `0` | `12` | `0` | Product ID alignment, cart migration, SAR currency rounding, WhatsApp summaries, AR/EN i18n |
| `npx tsx scripts/stage04k.test.ts` | `0` | `17` | `0` | Fail-closed UID, zero-price `/orderRequests`, `1..99` qty bounds, duplicate prevention |
| `npx tsx scripts/stage04l.test.ts` | `0` | `20` | `0` | Admin allowlist, halala pricing, review/verify/approve/reject transitions, tracker mapping |
| `npx tsx scripts/stage04l1.test.ts` | `0` | `12` | `0` | Privilege escalation blocks, atomic stock deduction, split-line oversell, `PM-XXXXXX` collisions |
| `npx tsx scripts/stage04m.test.ts` | `0` | `8` | `0` | Contract parity, Spark rules invariants, stock failure blocking, WhatsApp request format |
| `npx tsx scripts/stage04m2.customer.test.ts` | `0` | `6` | `0` | Zero-price contract, retry idempotency, legacy `under_review -> reviewing`, allowlist parity |
| `npx tsx scripts/stage04n.test.ts` | `0` | `6` | `0` | Spark security boundaries, Customer submission, Admin halala promotion, rejection flow |
| `node scripts/audit-rules.mjs` | `0` | `1` | `0` | Static security & blueprint validation on `firestore.rules` + `firebase-blueprint.json` |
| **Customer Standalone Total** | **`0`** | **`82`** | **`0`** | **100% of standalone Customer unit & static suites passed** |

---

## 2. Cross-App Script & Live Emulator Behavior in Standalone Customer Container
- **`npx tsx scripts/stage04n24.crossapp.test.ts` (without `PALM_ADMIN_DIR` set):** Exited **`1`** (`Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/tmp/stage04m2/admin/src/lib/orderRequests.ts'`). Reason: `/tmp/stage04m2/admin` is a separate Admin workspace not present in `/tmp` of this standalone Customer container (`stage04n24.crossapp.test.ts` is a dual-repo cross-app harness requiring `PALM_ADMIN_DIR`).
- **Live Firebase Emulator (`timeout 10s npx firebase emulators:start --only auth,firestore --project palm-metric-app`):** **`BLOCKED — NO_JAVA`** (`sh: 1: java: not found`, `Error: Could not spawn java -version`; `firebase-tools` `15.36.0` is installed, Java runtime is absent).
