# Palm Metric — Stage 04N Admin E2E Report

## 1. Scope & Workflow Execution
- **Admin Application**: Palm Metric Admin App (`palm-metric-admin-`).
- **Dashboard & Filtering**: Real-time subscription to `/orderRequests` with filters for pending review, reviewing, verified, rejected, and order created.
- **Review & Approval Workflow**: Inspect items/customizations -> Recalculate authoritative pricing using halala-exact integer arithmetic -> Approve request -> Atomically deduct inventory -> Claim unique order number (`PM-XXXXXX`) -> Create official `/orders/{orderId}` record -> Write immutable audit trail.

## 2. Verification Results
- **Dashboard Synchronization**: Incoming customer order requests appear in real-time in the admin review queue.
- **Authoritative Pricing**: Server-calculated totals correctly validate base prices, sizes, and add-ons while ignoring client estimates.
- **Promotion & Audit**: Approved requests generate canonical `/orders` records linked via `sourceRequestId` and record structured audit logs in `/orderRequestAuditLogs`.
- **Rejection Management**: Admin rejection requires a mandatory reason (>3 chars), updates status to `rejected`, records admin metadata, and displays the exact reason on the customer tracker.
