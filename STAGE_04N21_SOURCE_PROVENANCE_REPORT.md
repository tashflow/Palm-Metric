# Palm Metric — Stage 04N.2.1 Source Provenance Report

**Report Date:** 2026-11-25T08:28:00Z  
**Stage:** `04N.2.1 — Final Release Baseline Lock & Independent Evidence Reconciliation`  
**Firebase Target:** Project `palm-metric-app` · Database `(default)` · Currency `SAR` · Fulfillment `Pickup only`

---

## 1. Authoritative Source Directories

| Application | Canonical Local Source Path | Upstream GitHub Repository | Upstream HEAD Verified | Earlier Checkpoint Commit | Local `.git` Directory |
| :--- | :--- | :--- | :--- | :--- | :---: |
| **Palm Metric Customer App** | `/app/applet` | `https://github.com/tashflow/Palm-Metric` | `9f265abfcd54585613470f71072ee91855147ffa` (`9f265ab`) | `c8ed343035e2cb3a52c456f4fc7380b8a6e2db67` (`c8ed343`) | **Absent** (AI Studio workspace) |
| **Palm Metric Admin App** | `/tmp/stage04m2/admin` | `https://github.com/tashflow/palm-metric-admin-` | `54e545382681a4e114257e3d035e22b94708f8fa` (`54e5453`) | `f432f1a413551d0e1b42f94a6c1c28bcaf300446` (`f432f1a`) | **Absent** (isolated local dir) |

### Upstream Commit Metadata (Read-Only Clones Verified in `/tmp/prov_cust` and `/tmp/prov_adm`)
- **Customer (`Palm-Metric`):**
  - `HEAD` `9f265ab` — Author: `TashFlow` · Date: `2026-11-23 13:09:23 +0300` · Message: `chore: prepare architecture for Firebase Spark plan`
  - Parent `c8ed343` — Author: `TashFlow` · Date: `2026-11-22 14:12:00 +0300` · Message: `feat: enhance branding and modernize app architecture`
- **Admin (`palm-metric-admin-`):**
  - `HEAD` `54e5453` — Author: `TashFlow` · Date: `2026-11-23 13:09:59 +0300` · Message: `feat(orders): implement order requests management`
  - Parent `f432f1a` — Author: `TashFlow` · Date: `2026-11-22 14:12:57 +0300` · Message: `feat: add product customization data structures`

> **Provenance Resolution Note:** Earlier Stage 04M.2 prompt instructions referenced `c8ed343` (Customer) and `f432f1a` (Admin). Both upstream repositories had since advanced one commit ahead (`9f265ab` and `54e5453`). Neither `/app/applet` nor `/tmp/stage04m2/admin` contains a `.git` folder; provenance was established by read-only `git clone` into `/tmp/prov_cust` and `/tmp/prov_adm` and running `diff -rq`.

---

## 2. Delta Summary vs Upstream `HEAD`

### 2.1 Customer App (`/app/applet` vs `tashflow/Palm-Metric@9f265ab`)
- **8 Modified Files:**
  1. `firebase-blueprint.json`
  2. `firestore.spark.rules`
  3. `scripts/stage04l1.test.ts`
  4. `scripts/stage04m.test.ts`
  5. `src/components/OrderTrackerPage.tsx`
  6. `src/lib/adminAuth.ts`
  7. `src/lib/firestoreSync.ts`
  8. `tsconfig.json`
- **Added Packaging & Test Scripts:**
  - `scripts/build-04m2-archives.mjs`, `scripts/build-04n-archives.mjs`, `scripts/build-04n1-archives.mjs`, `scripts/build-04n2-archives.mjs`, `scripts/build-04n21-archives.mjs`
  - `scripts/stage04m2.customer.test.ts`, `scripts/stage04n.test.ts`
- **Added Deliverables:** Stage `04M.2`, `04N`, `04N.1`, `04N.2`, and `04N.2.1` reports, manifests, and release ZIPs (+ `.sha256`).
- **Unmodified Production Rules:** `firestore.rules` matches upstream `9f265ab` (`ae299eca53afd201328c7480e702619d534e8c41cdfd83e3e5a6a46b2baa260d`).

### 2.2 Admin App (`/tmp/stage04m2/admin` vs `tashflow/palm-metric-admin-@54e5453`)
- **14 Modified Files:**
  1. `firebase-blueprint.json`
  2. `firestore.spark.rules`
  3. `scripts/stage04l.test.ts`
  4. `scripts/stage04m.test.ts`
  5. `src/App.tsx`
  6. `src/components/AdminAccessModal.tsx`
  7. `src/components/CustomerStorefrontPreview.tsx`
  8. `src/components/OrderRequestsView.tsx`
  9. `src/contexts/AuthContext.tsx`
  10. `src/lib/adminAllowlist.ts`
  11. `src/lib/authoritativePricing.ts`
  12. `src/lib/firebase.ts`
  13. `src/lib/orderRequests.ts`
  14. `src/types/index.ts`
- **Excluded Upstream Clutter:** Upstream root historical ZIPs (`palm-metric-admin-stage04l.zip`, `palm-metric-stage04m-runnable.zip`, `palm-metric-stage04m1-runnable.zip`) are absent from `/tmp/stage04m2/admin`.
- **Unmodified Production Rules:** `firestore.rules` matches upstream `54e5453` (`1845bf0aa19da7ace3c1d92fde50a9ecf009ce3139c252e357dfd4369885a474`).

---

## 3. Shared Security Rules, Blueprints & Firebase Config Integrity

| Artifact | Customer SHA-256 | Admin SHA-256 | Parity Status |
| :--- | :--- | :--- | :---: |
| `firestore.spark.rules` (55,231 bytes) | `254b57c96e081a007cdcb683ccbe94aeaa7727258fa75e5afeac53d69e8a0a0d` | `254b57c96e081a007cdcb683ccbe94aeaa7727258fa75e5afeac53d69e8a0a0d` | **Identical** |
| `firebase-blueprint.json` (17,323 bytes) | `3fff626645ad354e239640e68bea1b3831e4f09a8e4a2264ca76e7429e80e963` | `3fff626645ad354e239640e68bea1b3831e4f09a8e4a2264ca76e7429e80e963` | **Identical** |
| `firestore.rules` (undeployed prod rules) | `ae299eca53afd201328c7480e702619d534e8c41cdfd83e3e5a6a46b2baa260d` (32,125 B) | `1845bf0aa19da7ace3c1d92fde50a9ecf009ce3139c252e357dfd4369885a474` (20,068 B) | Preserved untouched |
| `src/lib/firebase.ts` target | `palm-metric-app` / `(default)` | `palm-metric-app` / `(default)` | **Aligned** |
| `firebase-applet-config.json` | `universal-nomad-kwpgt` *(AI Studio template leftover; not imported by `src/lib/firebase.ts`)* | `palm-metric-app` / `(default)` | Noted non-blocking |

- **GitHub & Production Safety Verified:** Zero `git push`, zero `firebase deploy`, zero Cloud Functions deployments, and zero writes to live production Firestore `palm-metric-app` were executed.
