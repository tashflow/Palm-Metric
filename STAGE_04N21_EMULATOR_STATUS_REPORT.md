# Palm Metric — Stage 04N.2.1 Firebase Emulator Execution Status Report

**Report Date:** 2026-11-25T08:28:00Z  
**Target Firebase Project:** `palm-metric-app` · **Firestore Database:** `(default)`  
**Deployment Guardrail:** Local Emulator Only — Zero Production Deployments / Zero Live Firestore Writes

---

## 1. Environment Inspection & Emulator Execution Result

| Runtime / Tool | Verification Command | Observed Result | Status |
| :--- | :--- | :--- | :---: |
| **Java Runtime (`java`)** | `which java` / `ls /usr/lib/jvm* /opt/java*` | `NO_JAVA` / `NO_JVM_DIRS` | **`BLOCKED`** |
| **Firebase CLI** | `firebase --version` (`which firebase`) | `15.36.0` (`/usr/local/bin/firebase`) | Ready |
| **Node.js / npm** | `node -v` / `npm -v` | `v22.23.5` / `10.9.9` | Ready |
| **Firebase Auth & Firestore Emulator** | `timeout 10s firebase emulators:start --only auth,firestore --project palm-metric-app` | **Exit `1`:** `Error: Could not spawn java -version. Please make sure Java is installed and on your system PATH.` | **`BLOCKED`** |

---

## 2. Classification & Integrity Commitment

- **Live Emulator Status:** **`BLOCKED`** — Real Firebase Auth and Firestore Emulator binaries (`firestore-emulator.jar`) could **not** boot in this container due to the absence of Java (`NO_JAVA`).
- **Strict Non-Substitution Policy:** Simulated/mocked TypeScript rule tests (`scripts/stage04n.test.ts` and `scripts/stage04m.test.ts`) pass deterministically in-memory and are explicitly classified as **Simulated / Mocked / Static** — **never** misrepresented as live Firebase Emulator runs.

---

## 3. Configuration & Host Prerequisites to Run Live Emulator Verification

1. **Java Runtime:** Install JDK 17+ or 21+ on the execution host (`java -version` available on `PATH`).
2. **Emulator Config (`firebase.json`):** Add an `"emulators"` block (`auth` on `9099`, `firestore` on `8080`) or invoke with `--config` pointing `"firestore.rules"` to `firestore.spark.rules` during local Spark verification. *(Currently Customer `firebase.json` only sets `"firestore": { "rules": "firestore.rules" }`, and Admin does not ship a `firebase.json`.)*
3. **SDK & Rules Unit Testing:** Install `@firebase/rules-unit-testing` in `devDependencies` (omitted in this container because Java is absent and emulator execution cannot run) and optionally wire `connectAuthEmulator` / `connectFirestoreEmulator` behind an explicit emulator flag.
4. **Execution Command:** Run `firebase emulators:exec --only auth,firestore --project palm-metric-app "<test-command>"` on a Java-equipped host.
