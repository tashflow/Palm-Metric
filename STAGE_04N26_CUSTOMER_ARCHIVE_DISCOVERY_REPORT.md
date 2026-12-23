# Palm Metric — Stage 04N.2.6 Customer Archive Discovery Report

**Date:** 2026-11-27T16:38:30Z  
**Stage:** `04N.2.6 — Customer Workspace Identity Recovery & Standalone Release Verification`  
**Mode:** Strict Read-Only Investigation (`TARGET: PALM METRIC CUSTOMER APP ONLY`)  
**Workspace:** `/app/applet`

---

## 1. Recovery Result Summary
- **Identity A (`palm-metric-stage04n24-customer.zip`, 143 files, `28,158,125` bytes, SHA-256 `f98e56463fb29a00a78eb1b58dcc915dfa7394da65878fc93e6fc56b310dec88`):** **RECOVERED AND VERIFIED** at `/app/applet/palm-metric-stage04n24-customer.zip` (`sha256sum -c`: `OK`).
- **Identity B (108 files, `28,099,225` bytes, SHA-256 `d01917c4c12146dd70d9c094e1efa9325d78fa7c4f6534438e31aba6f498f0a8`):** **NOT PRESENT** anywhere in `/app/applet`, `/app`, or `/tmp` in this container.
- **Identity A 143-File Structural Breakdown:**
  - `src/`: `46` files
  - `scripts/`: `17` files
  - `public/`: `12` files
  - `functions/`: `9` files
  - Root historical `STAGE_04*` reports/manifests (`04E` through `04N2`): `45` files
  - Root config, lockfile, rules, and blueprint files: `14` files
  - **Total:** `46 + 17 + 12 + 9 + 45 + 14 = 143` files (explaining why stripped/repackaged subsets omit `STAGE_04*` reports or `functions/` to yield `108` files).

---

## 2. Complete Discovered Archive Inventory (`16` `.zip` Files in `/app/applet`; `0` in `/tmp`)

| Filename | Path | Size (Bytes) | Files | SHA-256 | Source Workspace | Mtime (UTC) | Identity Match |
| :--- | :--- | :---: | :---: | :--- | :--- | :--- | :---: |
| `palm-metric-stage04n24-customer.zip` | `/app/applet/palm-metric-stage04n24-customer.zip` | `28,158,125` | `143` | `f98e56463fb29a00a78eb1b58dcc915dfa7394da65878fc93e6fc56b310dec88` | Customer (`/app/applet`) | `2026-11-27T16:06:42.629Z` | **Identity A** |
| `palm-metric-stage04n24-admin.zip` | `/app/applet/palm-metric-stage04n24-admin.zip` | `1,844,172` | `64` | `c00e9e4c4558d5f2b7841369289177484466fd2c3a13d62578fa33cc9fff143f` | Admin (`/tmp/stage04m2/admin`) | `2026-11-27T16:06:40.884Z` | Admin 04N.2.4 |
| `palm-metric-stage04n22-customer.zip` | `/app/applet/palm-metric-stage04n22-customer.zip` | `28,144,746` | `141` | `759c24547683adfdcd93960ed456363a2cd3f21cebf0ed4a578677834317da75` | Customer (`/app/applet`) | `2026-11-27T16:06:51.545Z` | Neither |
| `palm-metric-stage04n22-admin.zip` | `/app/applet/palm-metric-stage04n22-admin.zip` | `1,843,651` | `64` | `ad28dca66b68d58b49159283462fe8ad41a69c5ec4bcd5ca8295cb7f0b81a105` | Admin (`/tmp/stage04m2/admin`) | `2026-11-27T16:06:40.846Z` | Neither |
| `palm-metric-stage04n21-customer.zip` | `/app/applet/palm-metric-stage04n21-customer.zip` | `28,142,817` | `140` | `8328e8456df004eae78356e3514e7507fb11b3d106de58b320f3e7b776ee031f` | Customer (`/app/applet`) | `2026-11-27T16:06:44.196Z` | Neither |
| `palm-metric-stage04n21-admin.zip` | `/app/applet/palm-metric-stage04n21-admin.zip` | `1,843,651` | `64` | `ad28dca66b68d58b49159283462fe8ad41a69c5ec4bcd5ca8295cb7f0b81a105` | Admin (`/tmp/stage04m2/admin`) | `2026-11-27T16:06:40.714Z` | Neither |
| `palm-metric-stage04n2-customer.zip` | `/app/applet/palm-metric-stage04n2-customer.zip` | `28,131,159` | `134` | `a70474bd2f2509ba656a17dd1745a7d9db17f0a53e36d3a7bcfee389d3854393` | Customer (`/app/applet`) | `2026-11-27T16:06:48.118Z` | Neither |
| `palm-metric-stage04n2-admin.zip` | `/app/applet/palm-metric-stage04n2-admin.zip` | `1,843,328` | `64` | `69e7af5e5f00e4546ac88e389aca5e7c2c60db4973f859cc0c5d7402df7e9708` | Admin (`/tmp/stage04m2/admin`) | `2026-11-27T16:06:40.925Z` | Neither |
| `palm-metric-stage04n1-customer.zip` | `/app/applet/palm-metric-stage04n1-customer.zip` | `28,124,612` | `125` | `f758ca6aa43945aadafef6f8517703e07cb6cd349a365f41e2f251932a815f74` | Customer (`/app/applet`) | `2026-11-27T16:06:54.877Z` | Neither |
| `palm-metric-stage04n1-admin.zip` | `/app/applet/palm-metric-stage04n1-admin.zip` | `1,847,487` | `63` | `8f2acbe38e7798206209c74aca983dc058cf8566e24a430282722e42d785ed9a` | Admin (`/tmp/stage04m2/admin`) | `2026-11-27T16:06:40.693Z` | Neither |
| `palm-metric-stage04n-customer.zip` | `/app/applet/palm-metric-stage04n-customer.zip` | `28,123,290` | `124` | `1786155e08111555d299d2f52e4ea4ebf94a9d323b2d7d306de6bae257f1591b` | Customer (`/app/applet`) | `2026-11-27T16:06:56.598Z` | Neither |
| `palm-metric-stage04n-admin.zip` | `/app/applet/palm-metric-stage04n-admin.zip` | `1,847,487` | `63` | `8f2acbe38e7798206209c74aca983dc058cf8566e24a430282722e42d785ed9a` | Admin (`/tmp/stage04m2/admin`) | `2026-11-27T16:06:40.791Z` | Neither |
| `palm-metric-stage04m2-customer.zip` | `/app/applet/palm-metric-stage04m2-customer.zip` | `28,104,548` | `108` | `7fe31a280e09f8bd2d2d2d6d182e6c5cffa57a261f96640f7d3c8b6161b3211c` | Customer (`/app/applet`) | `2026-11-27T16:06:49.852Z` | Neither |
| `palm-metric-stage04m2-admin.zip` | `/app/applet/palm-metric-stage04m2-admin.zip` | `1,847,487` | `63` | `7028713d5c6fcf2fc6187156a068c1e0f1b340a3364c73085c428d469cb1df4e` | Admin (`/tmp/stage04m2/admin`) | `2026-11-27T16:06:40.732Z` | Neither |
| `palm-metric-stage04l1-runnable.zip` | `/app/applet/palm-metric-stage04l1-runnable.zip` | `28,469,037` | `98` | `d59101b4aaff311d2b711676a100c09e32bb118b9630125dc6ef7380828c27af` | Customer (`/app/applet`) | `2026-11-27T16:06:46.354Z` | Neither |
| `palm-metric-stage04l-runnable.zip` | `/app/applet/palm-metric-stage04l-runnable.zip` | `28,448,951` | `96` | `86649b88ea4db52633a9194d6e6ed7b1c3c6c340e36dde504731c25dc8c2fc55` | Customer (`/app/applet`) | `2026-11-27T16:06:53.220Z` | Neither |
