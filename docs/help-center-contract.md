# Help Centre contract

All paths below are under `/api/v1/help`. JSON successes use `{ success: true, data }`. Deletions return 204. Use the standard LMS API error response for 400, 401, 403, 404 and 409.

## Public

| Method and path | Input | Response data |
| --- | --- | --- |
| GET `/categories` | — | Active categories with `id`, `slug`, `name`, `requiresCourse` and `subcategories` |
| GET `/articles` | Optional `q`, category slug as `category`, and `limit` from 1 to 100 | Summaries with `id`, `slug`, `title`, `categoryId` and `categorySlug`. Exact title matches rank first, followed by title contains matches and then keyword or body matches. |
| POST `/articles/search` | JSON object with optional `q` (up to 200 characters), `category` (slug up to 120 characters), and integer `limit` (1–100), and optional `helpSessionId` for attribution | Same article summaries, ordering and visibility as GET `/articles`. |
| GET `/articles/:slug` | — | Summary plus sanitized `bodyHtml`. Each successful GET adds one view. |
| POST `/sessions` | Empty | 201 with `id` and `startedAt` |
| POST `/sessions/:id/context` | Authenticated JSON with optional `courseId` | 204 after binding the session to verified account or course scope. 403 for an unavailable or incompatible scope. |
| POST `/articles/:slug/vote` | `{ helpful: boolean, helpSessionId: string }` | `{ helpful: boolean }` with the recorded vote. The first vote per article and session wins, and retries return that vote. |

Send interactive search terms in the POST body. Keep terms in screen state across Help Centre navigation. Use GET `/articles` with its existing query parameters for compatibility with existing callers.

Public articles must be published, have audience `public`, and belong to an active category. Drafts, deleted articles and `staff` articles return 404 on public detail and vote. Render `bodyHtml` with normal client-side HTML safety controls.

## Administration

All `/admin` paths require an authenticated session with `support.manage`.

- `GET /admin/articles` and `GET /admin/articles/:id` return article summaries plus `bodyMd`, `keywords`, `audience`, `published`, `views`, `helpfulYes`, `helpfulNo`, `voteCount`, `helpfulRate` and `needsReview`. The rate is a 0–1 fraction, or null before the first vote. Review starts at 20 votes and a rate below 0.5.
- `POST /admin/articles` creates with `slug`, `title`, `categoryId`, `bodyMd`, and optional `keywords`, `audience` (`public` or `staff`) and `published`. New articles default to unpublished and public audience. `PATCH /admin/articles/:id` updates the same fields, including publishing. `DELETE /admin/articles/:id` removes the article from queries while retaining its ID, slug and historical counters.
- `GET /admin/categories` adds `queue`, `defaultPriority`, `slaFirstResponseMin` and nullable `slaResolveMin` to the public fields. `POST /admin/categories` creates a category and `PUT /admin/categories/:id` replaces those editable fields. `DELETE /admin/categories/:id` returns 409 while any active article uses it. Seed priority and timers use the planned 08:00–17:00 business day (540 minutes). Feedback has no resolution target.

## Ticket and mobile integration

- Start one help session when a Help Centre visit starts, including signed-out and deep-linked visits. Use the same opaque ID across search, article votes and subsequent intake. The session records `id`, UTC `started_at` and the first helpful outcome in `helpful_at`. Search records a selected category and uses verified scope from a bound session. Passing a raw course or tenant in the search body does not establish scope. Views, negative votes and repeated votes do not set the outcome.
- For C5, persist the optional `helpSessionId` on a ticket as `support_tickets.help_session_id`, referencing `support_help_sessions.id`. Verify a supplied ID exists, index the ticket column when creating it, and retain existing requester and course authorization. Treat it as correlation data.
- For C6 and C12, carry the selected category, article slug when available, course context when supplied, and help-session ID into the future ticket flow. Use the public search with `limit=3` for suggested articles. Signed-out access/login submissions require the approved contact path.
- For reporting, count a helpful session as deflected only if no ticket links back to it. A single session can contain multiple article votes.

## Web entry and contact activation

- Public routes are `/help` and `/help/articles/:slug`. The sign-in Help link preselects `category=access-login`. Course entry uses `courseId`, preserved through article navigation and the return link.
- The web client keeps each opaque session for up to 30 minutes in the current tab, keyed by course and account context. Session storage preserves the visit across reloads when available. Use the session already associated with the visit when passing context into C6.
- Signed-in users with `support.create` can open `/support/new` from the Help Centre or after a negative article vote. The route carries the category slug, article slug and optional course ID. Intake uses the same help session for helpful votes and ticket creation. Signed-out users can sign in. External contact and access/login intake remain unavailable until `SUPPORT_SIGNED_OUT_CONTACT_URL` holds the approved public HTTPS destination.
- The editor lives at `/admin/help/articles` and uses the same `support.manage` capability for navigation and direct access.

## Seed content and refreshes

Starter categories and articles live in `LMS-Server/src/scripts/helpCenterContent.ts`. Both commands run inside the API container and are safe to repeat.

- `node dist/scripts/seedHelpCenter.js` adds missing categories and articles and changes nothing that exists.
- `node dist/scripts/seedHelpCenter.js --refresh` is a dry run that lists what a refresh would do. Add `--apply` to write. A refresh rewrites the title, body and keywords of a seeded article only when nobody has edited it (its text still matches an earlier seed revision in `seedRevisions`). Edited and deleted articles are kept and reported. Slug, category, published state and counters never change. New articles are added. Articles marked `published: false` arrive as unpublished drafts; publish them in **Help articles** when the feature's production switch is on.
- When you change a seeded article, add the SHA-256 of its old `${title}\n\n${body}` to `seedRevisions` so existing installs pick up the new text.
