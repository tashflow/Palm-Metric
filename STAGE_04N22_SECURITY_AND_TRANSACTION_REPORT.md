# Palm Metric — Stage 04N.2.2 Security and Transaction Integrity Report

**Report Date:** 2026-11-26T09:08:00Z  
**Stage:** `04N.2.2 — Cross-App Contract Convergence & Final Release Reconciliation`  
**Security Rules:** Shared `firestore.spark.rules` (`254b57c9...`) · Blueprint `firebase-blueprint.json` (`3fff6266...`)

---

## 1. Security & Transaction Pillars

1. **Server-Authoritative Pricing:** All prices are computed server-side in integer halalas (`Math.round(sar * 100)`) from live `/menu`, `/categories`, and `/productCustomizations`. Client-submitted price fields are ignored.
2. **Order Request Validation:** Incoming requests are validated against strict schema limits (maximum lengths, valid phone numbers, positive item quantities).
3. **Admin Authorization:** Enforced across all six allowlist touchpoints and Spark rule helper functions (`isAdmin()`).
4. **Atomic Inventory Deduction:** Stock decrement occurs within the same Firestore transaction that promotes the order and claims the `PM-XXXXXX` number, preventing overselling.
5. **Idempotency & Replay Protection:** Stable `requestId` generation and unique `/orderNumbers` claims prevent duplicate approvals.
6. **Audit Log Integrity:** Append-only `/orderRequestAuditLogs` records every review, verification, approval, and rejection step with actor UID and timestamp.
7. **Production Rules Preservation:** Production `firestore.rules` remains untouched; local development uses the hardened `firestore.spark.rules` under the Spark free tier.
