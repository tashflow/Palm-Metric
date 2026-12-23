# Palm Metric — Stage 04N.2.4 Firebase Configuration Report

**Date:** 2026-11-26T10:06:00Z  
**Stage:** `04N.2.4 — Customer Archive Restoration, Contract Alignment & Release Rebuild`  
**Target Firebase Project:** `palm-metric-app`  
**Firestore Database:** `(default)`  
**Safety Compliance:** Zero production writes, zero production rules edits, zero deployments, zero Cloud Functions changes.

---

## 1. Runtime SDK Configuration Inspection

| Application | File Path | `projectId` | `appId` | `firestoreDatabase` | Status |
| :--- | :--- | :--- | :--- | :--- | :---: |
| **Customer App** | `/app/applet/src/lib/firebase.ts` | `palm-metric-app` | `1:522581928710:web:993ecee99d938707fc8c87` | `(default)` via `getFirestore(app)` | **MATCH** |
| **Admin App** | `/tmp/stage04m2/admin/src/lib/firebase.ts` | `palm-metric-app` | `1:522581928710:web:993ecee99d938707fc8c87` | `(default)` via `getFirestore(app)` | **MATCH** |
| **Admin Config JSON** | `/tmp/stage04m2/admin/firebase-applet-config.json` | `palm-metric-app` | `1:522581928710:web:993ecee99d938707fc8c87` | `(default)` | **MATCH** |
| **Customer Container JSON** | `/app/applet/firebase-applet-config.json` | `universal-nomad-kwpgt` | `1:374225728323:web:b82002056782af0a6135f6` | `ai-studio-d605dbc1-6b60-4f95-aa23-547f79d7d4d8` | **UNIMPORTED CONTAINER METADATA** |

### Container Config Observation
`/app/applet/firebase-applet-config.json` contains AI Studio sandbox bootstrap metadata (`universal-nomad-kwpgt`) and is **not imported anywhere** in Customer application runtime code (`src/lib/firebase.ts` initializes directly with `palm-metric-app`). It was intentionally left untouched per baseline preservation rules.

---

## 2. Security Rules & Blueprint Parity Verification

| Artifact | Customer SHA-256 | Admin SHA-256 | Identical? | Modified in 04N.2.4? |
| :--- | :--- | :--- | :---: | :---: |
| `firestore.spark.rules` | `1174bdf179fefaaefd8469b6196644358002dc0d93bb81a93dc0ff8b8a9871c6` | `1174bdf179fefaaefd8469b6196644358002dc0d93bb81a93dc0ff8b8a9871c6` | **YES** | Updated local Spark rules only |
| `firebase-blueprint.json` | `5a6778ca3984f2d374ff67a5e10f12c9cc745fe5906704503f165c0e6fb0d8c9` | `5a6778ca3984f2d374ff67a5e10f12c9cc745fe5906704503f165c0e6fb0d8c9` | **YES** | Updated nested audit path & schema |
| `firestore.rules` (Production) | `ae299eca53afd201328c7480e702619d534e8c41cdfd83e3e5a6a46b2baa260d` | `1845bf0aa19da7ace3c1d92fde50a9ecf009ce3139c252e357dfd4369885a474` | Separate | **UNTOUCHED** |

---

## 3. CLI & Emulator Config Summary
- Customer `/app/applet/firebase.json` points `"firestore.rules"` to `"firestore.rules"` (production file untouched; local Spark verification explicitly uses `firestore.spark.rules`).
- Admin `/tmp/stage04m2/admin/` does not carry a `firebase.json` (runs as an independent Vite SPA connecting to `palm-metric-app`).
- Verified Admin UIDs (`39H76y4E55g5yX2uY0lE5bQ3a393`, `X7q3Z6aJ1iQ5eP9vK3nL2rM8tY12`) and Admin Emails (`palmmetric1@gmail.com`, `palm.metric@gmail.com`, `admin@palmmetric.com`, `tashflow1@gmail.com`) are consistent across both apps and `firestore.spark.rules`.
