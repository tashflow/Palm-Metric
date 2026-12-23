# Palm Metric — Stage 04N.2.4 Regression Verification Report

**Date:** 2026-11-26T10:06:00Z  
**Stage:** `04N.2.4 — Customer Archive Restoration, Contract Alignment & Release Rebuild`  
**Verification Scope:** Live workspaces (`/app/applet` and `/tmp/stage04m2/admin`) AND freshly extracted archive directories (`/tmp/extract_04n24_cust` and `/tmp/extract_04n24_adm`).

---

## 1. Independent Build & Extraction Verification

| Application | Extraction Diff (`diff -rq`) | TypeScript (`npx tsc --noEmit`) | Production Bundle (`vite build`) |
| :--- | :---: | :---: | :---: |
| **Customer App** (`palm-metric-stage04n24-customer.zip`) | **PASS** (`0` differences across `143` files) | **PASS** (exit `0`) | **PASS** (`2,131` modules, `2.03s`, JS `1,573.23 kB`, CSS `66.70 kB`) |
| **Admin App** (`palm-metric-stage04n24-admin.zip`) | **PASS** (`0` differences across `64` files) | **PASS** (exit `0`) | **PASS** (`1,712` modules, `1.81s`, JS `1,478.76 kB`, CSS `40.50 kB`) |

---

## 2. Deterministic Automated Test Inventory (`126 / 126` Passed, `0` Failed)

### Customer App Suites (`82` Checks: `81` Dynamic Tests + `1` Static Audit)
| Suite File | Checks | Passed | Failed | Scope |
| :--- | :---: | :---: | :---: | :--- |
| `scripts/stage04d.test.ts` | 12 | 12 | 0 | Client cart migration, halala rounding, WhatsApp, i18n |
| `scripts/stage04k.test.ts` | 17 | 17 | 0 | Zero-price requests, UID ownership, bounds, idempotency |
| `scripts/stage04l.test.ts` | 20 | 20 | 0 | Admin auth, pricing, stock bounds, promotion, tracker |
| `scripts/stage04l1.test.ts` | 12 | 12 | 0 | Privilege escalation blocks, atomic stock, SKU aggregation |
| `scripts/stage04m.test.ts` | 8 | 8 | 0 | Cross-app contract parity, Spark security invariants |
| `scripts/stage04m2.customer.test.ts` | 6 | 6 | 0 | Zero-price payload, retry idempotency, tracker mapping |
| `scripts/stage04n.test.ts` | 6 | 6 | 0 | Spark boundary checks, halala pricing, concurrency |
| `scripts/audit-rules.mjs` | 1 | 1 | 0 | Static rule & blueprint verification (`firestore.rules`, `firebase-blueprint.json`) |

### Cross-App Integration Suite (`8` Tests)
| Suite File | Tests | Passed | Failed | Scope |
| :--- | :---: | :---: | :---: | :--- |
| `scripts/stage04n24.crossapp.test.ts` | 8 | 8 | 0 | Shared Customer+Admin Spark simulator, 12-step happy path, `settings/pricing` discount/VAT parity, concurrent approval, split-line oversell, tamper/anonymous/terminal rejections |

### Admin App Suites (`36` Tests)
| Suite File | Tests | Passed | Failed | Scope |
| :--- | :---: | :---: | :---: | :--- |
| `scripts/stage04l.test.ts` | 18 | 18 | 0 | Admin allowlist, Spark rule invariants, nested audit rules, halala pricing, stock depletion |
| `scripts/stage04m.test.ts` | 8 | 8 | 0 | Blueprint parity, request normalization, stock decrement |
| `src/lib/productCustomizations.test.ts` | 10 | 10 | 0 | Customization groups/options, SAR decimal math, security checks |

**Grand Total:** `82 + 8 + 36 = 126` deterministic checks passed (`0` failures), reproduced identically from freshly extracted release archives.
