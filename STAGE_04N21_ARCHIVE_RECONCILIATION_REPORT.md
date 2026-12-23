# Palm Metric — Stage 04N.2.1 Archive Reconciliation Report

**Report Date:** 2026-11-25T08:28:00Z  
**Manifest Reference:** `/STAGE_04N21_SHA256_MANIFEST.json`  
**Verification Scope:** Complete container scan (`/app/applet` + `/tmp`), independent ZIP extraction, `diff -rq`, and SHA-256 verification.

---

## 1. Locked Authoritative Stage 04N.2.1 Release Baseline

Stage `04N.2.1` locks **one** authoritative archive per application after applying and verifying 3 cross-app / Spark security rules compatibility fixes in the Admin App (`verifiedPricing.orderType: 'pickup'`, `'price_verified' -> 'price_verification'` audit mapping + Spark length clamping, and `legacy-milk` fallback alignment).

| Application | Canonical Archive | Files | Size (Bytes) | Archive SHA-256 | Content Digest | `.sha256` Check |
| :--- | :--- | :---: | :---: | :--- | :--- | :---: |
| **Customer App** | `palm-metric-stage04n21-customer.zip` | **140** | **28,142,817** | `8328e8456df004eae78356e3514e7507fb11b3d106de58b320f3e7b776ee031f` | `f5595d97537b997b947dcd4b257e376b6d2f459909b76acc209344e2bf710994` | **`OK`** |
| **Admin App** | `palm-metric-stage04n21-admin.zip` | **64** | **1,843,651** | `ad28dca66b68d58b49159283462fe8ad41a69c5ec4bcd5ca8295cb7f0b81a105` | `813b1654c0381dd8768a88347e8d6f2d364ddb16febaa52720588304facd5a54` | **`OK`** |

### Exclusion & Safety Audit on Canonical Archives
- `.env.example`: **Included** in both Customer (`574` B) and Admin (`445` B) archives.
- `package.json`: **Included** in both Customer (`983` B) and Admin (`914` B) archives.
- `firestore.spark.rules` & `firestore.rules`: **Included** in both archives.
- `node_modules/`, `dist/`, `.git/`, `.aistudio/`, secret `.env*` files, and `STAGE_04N21_*` deliverables: **Excluded** from both archives.
- **Independent Extraction Diff (`diff -rq`):**
  - `palm-metric-stage04n21-customer.zip` extracted to `/tmp/verify_04n21_cust` (`140` files): **0 differences** vs `/app/applet` source tree.
  - `palm-metric-stage04n21-admin.zip` extracted to `/tmp/verify_04n21_adm` (`64` files): **0 differences** vs `/tmp/stage04m2/admin` source tree.

---

## 2. Reconciliation of Conflicting Stage 04N.2 Archive Claims

| Claimed Artifact in Prior Stage 04N.2 Inputs | Files | Size (Bytes) | Claimed SHA-256 | Present on Disk (`/app/applet` or `/tmp`)? | Reconciliation Outcome |
| :--- | :---: | :---: | :--- | :---: | :--- |
| **On-Disk Stage 04N.2 Customer** (`palm-metric-stage04n2-customer.zip`) | 134 | 28,131,159 | `a70474bd2f2509ba656a17dd1745a7d9db17f0a53e36d3a7bcfee389d3854393` | **Yes** (actual file on disk) | Verified valid 04N.2 snapshot; superseded by `04N.2.1` (`140` files, includes `STAGE_04N2_*` & `build-04n21-archives.mjs`) |
| **Alternative Claimed Customer** | 109 | 28,141,602 | `1ed5781e6526a1b29aa40c84d299b515f1b6d9a84050055feeb0e55cf98be351` | **No** (absent container-wide) | **Rejected** — unverified external packaging run (likely upstream ~108–109 files without Stage 04M.2–04N.2 artifacts) |
| **On-Disk Stage 04N.2 Admin** (`palm-metric-stage04n2-admin.zip`) | 64 | 1,843,328 | `69e7af5e5f00e4546ac88e389aca5e7c2c60db4973f859cc0c5d7402df7e9708` | **Yes** (actual file on disk) | Verified valid 04N.2 snapshot; superseded by `04N.2.1` after applying 3 Admin Spark/legacy-milk fixes |
| **Alternative Claimed Admin** | 87 | 1,870,040 | `e449dfcfbcf88ba0382e7faa726d06562752dd367438ad6ec2199902c5189efc` | **No** (absent container-wide) | **Rejected** — unverified external packaging run (+23 extra files not present in Admin source or upstream `54e5453`) |

---

## 3. Complete Historical Archive Inventory (Preserved on Disk)

All 10 predecessor archives remain untouched in `/app/applet/` for full audit traceability:

| Archive Filename | Stage | Files | Size (Bytes) | ZIP SHA-256 | Content Digest | Notes |
| :--- | :---: | :---: | :---: | :--- | :--- | :--- |
| `palm-metric-stage04l-runnable.zip` | 04L | 96 | 28,448,951 | `86649b88ea4db52633a9194d6e6ed7b1c3c6c340e36dde504731c25dc8c2fc55` | `d72f4a93349064d84b35f02a5e9840a467e635cea0bbe722275f8b91c4a808fe` | Historical Customer 04L baseline |
| `palm-metric-stage04l1-runnable.zip` | 04L.1 | 98 | 28,469,037 | `d59101b4aaff311d2b711676a100c09e32bb118b9630125dc6ef7380828c27af` | `6bc5a739a23f26382cb2ecb4e515f83434a90b6b7551e0f53f13b35ccd987ff0` | Historical Customer 04L.1 hardening |
| `palm-metric-stage04m2-customer.zip` | 04M.2 | 108 | 28,104,548 | `7fe31a280e09f8bd2d2d2d6d182e6c5cffa57a261f96640f7d3c8b6161b3211c` | `227bc5ac2a270e906c1bf77a2e5b4e36e62d281911466dc8aec1b86d9b87b1dc` | Omitted `.env.example` |
| `palm-metric-stage04m2-admin.zip` | 04M.2 | 63 | 1,847,487 | `7028713d5c6fcf2fc6187156a068c1e0f1b340a3364c73085c428d469cb1df4e` | `8d0855aa2f8586aa2097708447799b2a52184a38f57a409d611d388782f3983e` | Pre-reset `/tmp/stage04m2/admin`; omitted `.env.example` |
| `palm-metric-stage04n-customer.zip` | 04N | 124 | 28,123,290 | `1786155e08111555d299d2f52e4ea4ebf94a9d323b2d7d306de6bae257f1591b` | `35c916c5fe10175936fb8c28b4caee17f226cf83ab11b1cd3e7162fe7ed3119d` | Added `stage04n.test.ts` & 04N reports |
| `palm-metric-stage04n-admin.zip` | 04N | 63 | 1,847,487 | `8f2acbe38e7798206209c74aca983dc058cf8566e24a430282722e42d785ed9a` | `8d0855aa2f8586aa2097708447799b2a52184a38f57a409d611d388782f3983e` | Identical content to `04m2-admin.zip` |
| `palm-metric-stage04n1-customer.zip` | 04N.1 | 125 | 28,124,612 | `f758ca6aa43945aadafef6f8517703e07cb6cd349a365f41e2f251932a815f74` | `6589c8de491b2d727d2d47a8bb711c2492c3ff08ba159b8638ba9007d829640d` | Added `build-04n1-archives.mjs` |
| `palm-metric-stage04n1-admin.zip` | 04N.1 | 63 | 1,847,487 | `8f2acbe38e7798206209c74aca983dc058cf8566e24a430282722e42d785ed9a` | `8d0855aa2f8586aa2097708447799b2a52184a38f57a409d611d388782f3983e` | Byte-identical to `04n-admin.zip`; had 5 test failures |
| `palm-metric-stage04n2-customer.zip` | 04N.2 | 134 | 28,131,159 | `a70474bd2f2509ba656a17dd1745a7d9db17f0a53e36d3a7bcfee389d3854393` | `fe00c1051789727561e384173dc79e855b1928d817308ff8c2248ff6c62d65e0` | Restored `.env.example` + exit codes |
| `palm-metric-stage04n2-admin.zip` | 04N.2 | 64 | 1,843,328 | `69e7af5e5f00e4546ac88e389aca5e7c2c60db4973f859cc0c5d7402df7e9708` | `dda1c85acbefc133329041e32f4c40498cc7fee0f4c0323dc194af00a45ff588` | Reconciled Admin Spark code + `.env.example` |
