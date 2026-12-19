# Support ticket contract

Endpoints are under `/api/v1/support/tickets` and require LMS authentication. JSON uses the standard `{ success, data }` envelope. The default `view=own` is requester-facing. Use `view=staff` for the staff list, detail, reply and download. Writes to staff-only endpoints always enforce staff scope.

| Method and suffix | Contract |
| --- | --- |
| GET with no suffix | Filters `status`, `categoryId`, `courseId`, `priority`, `slaRisk` (`breached`, `due_soon`, `on_track`) and optional `before` cursor. Response has `tickets` and `nextBefore`, 50 tickets per page. |
| POST with no suffix | Takes `categoryId`, `subcategory`, `subject`, `body`, optional `courseId`, `tenantId`, `paymentId`, `helpSessionId`, `context`, and `channel` (`web`, `mobile`). Returns 201 with ticket `id` and `number`. |
| GET `/:id` | Returns ticket summary, safe category context, requester rating, authorized `actions`, and messages. Staff views also include requester and assignee IDs and escalation level. Payment ID appears only in the authorized billing staff detail and list. |
| POST `/:id/replies` or `/:id/notes` | Takes `body`, returns 201 with message `id`. Notes require staff access. |
| GET `/:id/attachments/:messageId` | Downloads an authorized message attachment. The same view rules apply to metadata and bytes. |
| PATCH `/:id/status` | Takes `status`. Returns 204. |
| GET `/:id/assignees` | Lists eligible `{ id, name }` options for the caller. |
| PATCH `/:id/assignment` | Takes `assigneeId`. Returns 204. |
| POST `/:id/escalations` | Takes `reason`. Returns 204 or 409 when no next level is available. |
| POST `/:id/dispute` | Takes `reason` and opens or returns an active dispute for the ticket’s linked payment. Returns 200 with `disputeId`. Requires current billing ticket scope and `billing.waive`. |
| PATCH `/:id/category` | Takes `categoryId`, `subcategory`, optional `courseId` and `tenantId`. Returns 204. |
| PUT `/:id/rating` | Takes integer `score` from 1 to 5. The requester can set or update one rating while the ticket is resolved. Returns 204. |

Intake, replies and notes can use multipart with one `attachment` part (PNG, JPEG or PDF, up to 5 MiB). Encode multipart context as a JSON string. Attachments are downloaded as files through the API. The immutable ticket ID is suitable for ticket and CSAT deep links. Mobile intake uses `channel=mobile` and the same requester routes. Public GET `/api/v1/help/contact` returns `{ signedOutUrl, accessLoginEnabled }`. Leave `SUPPORT_SIGNED_OUT_CONTACT_URL` unset until the operator approves a public HTTPS destination. Access/login intake is enabled only when that destination is configured, and ticket creation still requires a signed-in requester.

## Action scope

| Actor | Allowed actions within scope |
| --- | --- |
| Requester | Create in their own name, list and read their own tickets and public messages, reply, download public attachments and rate a resolved ticket. |
| Assigned course TA | Course queue view, public reply, note and status, manual escalation to an eligible next tier. |
| Assigned course lecturer | Course TA actions and assignment to eligible TAs on the same course. |
| Administrator | Staff actions for the system queue. |
| Extended Admin and Super Admin | Staff actions for their authorized system, billing and course queues, including course fallback. Only these tiers can reclassify into or out of billing. |

Staff need the relevant capability, current role where required, ticket tenant scope, and current course staffing where required. The tenant snapshot stays with the ticket if the course changes or loses its tenant. Source and destination authorization apply to moves. Former billing messages, notes and attachments retain their original billing scope. The requester retains their public conversation. Billing departure clears the payment link and replaces the subject and context for the destination. The ticket dispute action uses the same dispute creation service as the existing billing API. Refund and rejection remain billing actions.

## Events and business time

Ticket and message writes and their events commit in one transaction. Each event records its UUID, actor side, ticket, queue, course, tenant, handling tier, resolution cycle, relevant deadlines and UTC timestamp. Lifecycle events include `created`, `reply`, `note`, `status_changed`, `assigned`, `moved`, `escalated`, `routing_fallback` and `rated`. A status change with `to_value=resolved` is the resolution event. `billing_history_archived` and `dispute_opened` are restricted billing audit data. Event consumers should use an allowlist of event types and never place the event reason or ticket data in external messages.

The `support_business_calendar` key in `system_config` accepts JSON with `weekdays` (0 is Sunday), `opens` and `closes` (local HH:mm) and optional `holidays` (local YYYY-MM-DD). The default is Monday through Friday, 08:00–17:00 Africa/Johannesburg. C9 can use `getSupportCalendar`, `supportDeadline` and `supportBusinessMillisecondsBetween`. First public staff reply records the initial first-response result. Resolution pauses with remaining business milliseconds when waiting on the requester unless the deadline was already missed. A requester reply resumes it, and a reply within seven days of resolution opens a new resolution cycle. Queue moves retain recorded deadlines and cycles. C9 can use a distinct event `dedupe_key` for each first-response tier or resolution cycle.

## Notification handoff

Ticket creation, public replies, staff status changes and escalations enqueue generic notifications for currently eligible recipients. Requester-facing notifications link to `/support/tickets/:id`. A resolution uses `/support/tickets/:id?rate=1`, which opens the rating affordance on that ticket. Staff notifications link to `/support/queue/:id`. The native push payload stays unchanged and carries only its notification ID and installation metadata. Fetch `GET /api/v1/notifications/:id` with the authenticated user's session, then use the returned link. Access is checked again when reading a ticket or its notification.

Use `enqueueSupportEvent(eventId)` in the same write transaction after persisting eligible SLA events. It recognizes `escalated`, `first_response_breached` and `resolution_breached`. The unique event/user row prevents duplicate fan-out. The existing web and native push queues watch the in-app notification, and the email worker sends and retries the matching support outbox record. The worker drops delivery after recipient scope or the email address changes. External text never contains the ticket subject, message body, internal note, or payment reference.
