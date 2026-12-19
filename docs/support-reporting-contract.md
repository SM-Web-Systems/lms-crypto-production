# Support SLA and reporting

The SLA worker checks every 15 minutes after the writer hold is released. It reuses the ticket business calendar. The initial first-response due time is preserved. Once a ticket is escalated, its next unanswered escalation is eligible one effective first-response target after that transition, using the current category target and urgent priority. Feedback has no automatic escalation. Billing sends a single Super Admin reminder as its final tier. Urgent creation alerts use the eligible tiers for that ticket's queue and scope.

One resolution breach can be recorded per resolution cycle. A pause clears a future due time and preserves the remaining business time. A late resolution that falls between ticks is recovered from the persisted status change. A requester reopen starts a new cycle and preserves the first-response result.

The weekly digest queues once per eligible Super Admin for the previous Monday through Sunday. It starts on the first successful worker tick after 08:00 on Monday in Africa/Johannesburg and uses the same counting rules as the support report. Recipient access and email address are checked again before delivery. No-result search counts retain only phrases built from a fixed support vocabulary. Search bodies are not copied into telemetry or the digest.

## API and CSV

- `GET /api/v1/analytics/support` and `/support/export` require `support.manage` and current administrative scope.
- `GET /api/v1/analytics/support/mine` and `/support/mine/export` require `support.course_queue`. Current course assignments must match the tenant captured on the ticket or help session.
- `from` and `to` are inclusive Johannesburg calendar dates. Ticket creation date defines the cohort. Lifecycle outcomes use recorded state at report generation. The chart shows 12 weeks ending in the week containing `to`.
- `category`, `course`, `handler`, and `tenant` accept LMS IDs. `priority` and `roleTier` accept their existing values. Role tier represents the ticket's routing tier. Handler represents current assignee.
- Response and close durations use elapsed UTC minutes. SLA compliance compares the persisted deadlines. Reopened tickets preserve previous resolution windows. An unbreached open ticket with an outstanding SLA outcome is excluded from the compliance denominator. A resolution target is inapplicable to categories without one.
- Deflection is helpful sessions without a linked ticket divided by all eligible tracked sessions. Unattributed historical and anonymous sessions contribute to unrestricted aggregates. Handler, priority and role-tier filters return unavailable deflection and article metrics. Scoped results never infer a missing tenant from a public session.
