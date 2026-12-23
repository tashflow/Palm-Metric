# Palm Metric — Stage 04N Customer E2E Report

## 1. Scope & Workflow Execution
- **Customer Application**: Palm Metric Customer App (`Palm-Metric`).
- **Session Model**: Guest checkout utilizing Firebase Anonymous Authentication (`ensureGuestFirebaseSession`), maintaining session persistence across views.
- **Order Flow**: Product selection -> Customization -> Unpriced Order Request Submission (`/orderRequests/{requestId}`) -> Real-time Tracker updates (`OrderTrackerPage`) -> Official Order linking and WhatsApp summary.

## 2. Verification Results
- **Guest Session**: Anonymous authentication initializes successfully and provisions a secure UID.
- **Request Creation**: Unpriced payloads are written correctly to `/orderRequests` with `status: 'pending_review'` and `requestSource: 'customer-app-spark'`. Zero prices, subtotal, or totals are transmitted by the client.
- **Customer Tracker**: Real-time subscriptions reflect Submitted -> Review -> Verified -> Order Created states accurately, and display mandatory rejection reasons when orders are declined by admins.
- **WhatsApp Integration**: Bilingual WhatsApp summaries encode item lists, quantities, options, and special instructions correctly targeting `966506439172`.
