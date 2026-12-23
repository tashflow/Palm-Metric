# Palm Metric — Stage 04N.2 Firebase Emulator Execution Readiness Report

**Report Date:** 2026-11-25T07:58:35Z  
**Target Project:** `palm-metric-app`  
**Firestore Database:** `(default)`  
**Plan:** Firebase Spark (Local Emulator Verification Only — Zero Production Deployments)

---

## 1. Runtime & CLI Inspection (Verified Command Outputs)

| Component | Command Executed | Observed Result | Readiness |
| :--- | :--- | :--- | :--- |
| Java Runtime (`java`) | `which java` / `/usr/lib/jvm*` / `/opt/java*` | `NO_JAVA` / `NO_JVM_DIRS` | **BLOCKED** |
| Firebase CLI (`firebase`) | `firebase --version` (`which firebase`) | `15.36.0` (`/usr/local/bin/firebase`) | Ready |
| Node.js Runtime | `node -v` | `v22.23.5` | Ready |
| npm Package Manager | `npm -v` | `10.9.9` | Ready |
| Emulator Test Runner | `timeout 10s firebase emulators:start --only auth,firestore --project palm-metric-app` | Exit `1`: `Error: Could not spawn java -version. Please make sure Java is installed and on your system PATH.` | **BLOCKED** |

---

## 2. Configuration & SDK Readiness Audit

### 2.1 `firebase.json`
- **Customer (`firebase.json`)**: Contains `"firestore": { "rules": "firestore.rules" }` and `"functions"`. Does **not** currently define an `"emulators"` port block (`auth`, `firestore`, `ui`) or point Firestore Emulator rules to `firestore.spark.rules`.
- **Admin**: Does **not** contain a `firebase.json` file.

### 2.2 Firebase SDK Configuration (`src/lib/firebase.ts` & `firebase-applet-config.json`)
- **Customer App (`src/lib/firebase.ts`)**: Connects explicitly to Firebase project `palm-metric-app` (`getFirestore(app)` default database). Note that workspace root `firebase-applet-config.json` still holds the AI Studio container template metadata (`universal-nomad-kwpgt`), which is **not** imported by `src/lib/firebase.ts`.
- **Admin App (`src/lib/firebase.ts` & `firebase-applet-config.json`)**: Both connect explicitly to `palm-metric-app` / `(default)`.
- **Emulator Host Wiring**: Neither Customer nor Admin `src/lib/firebase.ts` invokes `connectAuthEmulator` / `connectFirestoreEmulator`, and `@firebase/rules-unit-testing` is not installed in `package.json` `devDependencies` (not added in Stage 04N.2 due to missing Java runtime preventing execution).

### 2.3 Safety Guardrails Verified
- Zero `firebase deploy` commands executed.
- Zero writes to production Firestore `palm-metric-app`.
- Production `firestore.rules` remains untouched and undeployed.

---

## 3. Emulator Execution Verdict & Unblocking Prerequisites

- **Firebase Emulator Execution Status:** **`BLOCKED`**
- **Root Cause:** No Java Runtime Environment / JDK (`java >= 17` or `>= 21` required by Firebase CLI `15.36.0` Firestore Emulator JAR) exists in this container image (`which java` -> `NO_JAVA`).

### Prerequisites Required in a Local/CI Host to Unblock Live Emulator Execution
1. Install JDK 17+ or 21+ (`java -version` available on `PATH`).
2. Add an `"emulators"` block to `firebase.json` (e.g., Auth port `9099`, Firestore port `8080`, pointing `firestore.rules` to `firestore.spark.rules` during local Spark verification) or pass `--config` to a local emulator config.
3. Add `@firebase/rules-unit-testing` to `devDependencies` and execute tests via:
   `firebase emulators:exec --only auth,firestore --project palm-metric-app "<test-command>"`.
