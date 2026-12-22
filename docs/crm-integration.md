# Help desk and CRM integration (LMS side)

Contract: the shared spec "Support tickets: CRM and LMS shared spec" (draft 0.3, 21 Dec 2026), with the LMS corrections in its review (status `waiting_on_user`, channel `mobile`, ticket `id` is a UUID, contact topics use the ticket category codes, no `set_priority` in v1). The LMS owns every ticket; the CRM mirrors it and sends actions.

## Flow 1: ticket mirror (LMS to CRM)
- Every mirrored ticket event (created, public reply, status, assignment, move, escalation, routing fallback, rating, missed target) bumps `support_ticket_versions.version` in the same transaction. Internal notes and billing audit rows do not.
- With `CRM_SYNC_ENABLED=true`, the same transaction writes a `crm_outbox` row holding the whole current ticket (`formType: lms-ticket`, `externalSubmissionId: <uuid>:<version>`).
- Billing-queue tickets carry only basic fields, with subject `Billing and payments`. No internal notes, attachment bytes (only LMS links) or payment data ever leave.

## Flow 2: public contact messages
- With sync on, each `/contact` message is queued as `formType: lms-contact` and system-queue admins are no longer emailed about it (the CRM answers it).

## Sending
- `crmOutboxWorker` runs every minute, at most 20 requests per run (CRM limit 30/min). Headers and the seven-line HMAC-SHA256 canonical string follow the spec; body is compact JSON; idempotency key fixed per row, nonce fresh per attempt.
- 200/201: sent. 400/401/403/413/422: rejected, logged, not retried. 408/409: retried next run. 429/5xx/network: 1 min, 5 min, 30 min, 2 h, then every 6 h, giving up after 3 days (`failed`).

## Flow 3: actions from the CRM
- `POST /internal/crm/ticket-actions` (not under `/api`, so the public site does not proxy it; reach it on the internal Docker network at the api container, port 3001).
- Checks: protocol version 1, `X-SM-Source: crm`, body hash, HMAC with `CRM_ACTIONS_SECRET` (comma-separated for rotation), timestamp within 5 min past / 30 s ahead (408), single-use nonce (409 `NONCE_REUSED`).
- Actor: `actor.ammaSub` must match `users.ammawallet_user_id` of an active account that can see the ticket in the LMS staff view, else 403 `ACTOR_NOT_ALLOWED`. The action then runs through the same service functions as the LMS screens.
- `expectedVersion` must equal the current version, checked in the same transaction (409 `VERSION_CONFLICT`, with `current`). `requestId` is applied once (repeat: 200 with `code: duplicate`).
- Actions: `reply`, `set_status`, `assign` (by `assigneeAmmaSub`). `set_priority` returns 422. Success returns the flow 1 body. Audit: `audit_log` action `support.crm_action`, details `via: CRM`.

## Settings
See `LMS-Server/.env.example`: `CRM_SYNC_ENABLED`, `CRM_INTAKE_URL`, `CRM_INTAKE_SOURCE` (default `lms-helpdesk`), `CRM_INTAKE_SECRET`, `CRM_ACTIONS_ENABLED`, `CRM_ACTIONS_SECRET`. Secrets go in the server environment only.

## Find in LMS
`/admin/users?search=<email>` opens the admin Users page with the search filled in.
