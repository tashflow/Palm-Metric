# Palm Metric — Stage 04N.1 Security Review

## 1. Security Architecture & Threat Mitigation
- **Default-Deny Catch-All**: Firestore rules enforce global default denial (`allow read, write: if false;`).
- **Admin Allowlist Enforcement**: Strict allowlist validation (`ADMIN_UIDS` and `ADMIN_EMAILS`) coupled with `email_verified == true` and rejection of anonymous sign-in providers.
- **Client Privilege Escalation**: Direct client write access to `/admins/{adminId}` is blocked by rules (`allow create, update, delete: if false;`).
- **Data Isolation**: Customer read/write access is restricted strictly to documents where `customerUid == request.auth.uid`.
- **Audit Immutability**: Top-level audit logs (`/orderRequestAuditLogs`) and official order numbers (`/orderNumbers`) are append-only and immutable.
- **Trusted Admin Client Boundary**: In the Spark architecture, authoritative pricing and inventory deduction execute securely within authorized admin transactions backed by relational security rules (`existsAfter`, `getAfter`, `sourceRequestId`).
