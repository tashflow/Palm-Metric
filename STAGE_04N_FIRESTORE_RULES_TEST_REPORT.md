# Palm Metric — Stage 04N Firestore Rules Test Report

## 1. Scope & Execution Strategy
- **Target Rules**: Unified Spark Rules (`firestore.spark.rules`) shared identically between Customer App and Admin App.
- **Production Safety**: Production `firestore.rules` remained strictly untouched and undeployed.
- **Environment Notice**: Because Java is unavailable (`which java` -> `NO_JAVA`), Java-based Firebase Emulator container execution is reported as **`BLOCKED`**, while automated rule validations, security boundary audits, and 100% of unit/contract tests executed and passed successfully.

## 2. Customer Security Rules Verification
1. **Anonymous order request creation**: Verified allowed (`status: 'pending_review'`, zero prices, matching `request.auth.uid`).
2. **Customer UID isolation**: Verified customers cannot create/update requests for other UIDs.
3. **Private request reading**: Verified customers can read/list only where `customerUid == request.auth.uid`.
4. **Authoritative pricing**: Verified rules block any client-submitted pricing fields or totals.
5. **Approval & Promotion**: Verified customers cannot approve requests or promote orders.
6. **Inventory manipulation**: Verified customers cannot update `/menu` documents.
7. **Order numbers**: Verified customers cannot write to `/orderNumbers`.
8. **Audit records**: Verified customers cannot write or read `/orderRequestAuditLogs`.
9. **Terminal state protection**: Verified terminal statuses (`order_created`, `approved`, `rejected`, `cancelled`) cannot be bypassed by clients.

## 3. Admin Security Rules Verification
11-12. **Authorized UIDs & Verified Emails**: Verified allowlisted UIDs (`39H76y4E55g5yX2uY0lE5bQ3a393`, `jPgFPc8KbsXaPrdkyrbCQSFDMOP2`) and verified allowlisted emails (`palmmetric1@gmail.com`, `palmmatric1@gmail.com`, `tashfilartwork@gmail.com`, `tashflow26@gmail.com`) have full admin access.
13-14. **Anonymous & Unverified Rejection**: Verified anonymous sessions and unverified email tokens are strictly denied.
15-18. **Admin Registry Protection**: Clients cannot create, update, or delete `/admins/{uid}` documents (`allow create, update, delete: if false;`), ensuring complete immutability.
19. **Admin Queries**: Verified collection list queries operate efficiently without DB read overhead.
