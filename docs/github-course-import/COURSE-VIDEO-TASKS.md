# Course video build tasks

The [Build Brief](COURSE-VIDEO-BUILD-BRIEF.md) governs product decisions. Keep the [handoff](COURSE-VIDEO-HANDOFF.md) current at each review, context reset or ownership swap.

| Task | Deliverable and acceptance | Depends on |
| --- | --- | --- |
| CV-01 · Baseline and fixtures | Verify PR #366 head and merge state, map existing pricing, permissions, access tiers, web/mobile rendering and direct download paths. Confirm Course Uploads URL, owner, template structure and media inventory using a synthetic example. Record the prerequisite ref and fixture hashes. Planning evidence is available. Actual Course Uploads compatibility remains open. | — |
| CV-02 · Package and asset intake | Add v2 fixture and validation, keep v1 imports working, map stable lesson IDs, bind assets to tenant and ownership, and retain checked original versions in private storage. A single import builds the draft and verifies both recovery references. Wrong-tenant, missing, changed or oversized assets fail safely. Use synthetic assets before a live fixture is available. | CV-01 LMS baseline |
| CV-03 · Price and approval policies | Map price to course access separately from certificate tiers. Reuse LMS scope checks, add per-video/course release intents, persist consent and audit events, and enforce immutable revision approvals. Test wrong tenant, role, channel, stale approvals, unset prices and bulk actions with mixed eligibility. | CV-01 and CV-02 contract |
| CV-04 · Protected playback | Select pilot provider using cost, mobile support and entitlement checks. Add private ingest and short-lived playback, deny raw/download paths and verify no secrets or stable URLs reach clients. Test purchases, refunds, bypass attempts via normal client entry points, tenant isolation and legacy compatibility. | CV-02 and CV-03 |
| CV-05 · Connect YouTube channels | Build feature-flagged Google OAuth for the platform and creator. Verify displayed/actual channel ID and permissions, store encrypted credentials, revoke correctly, and test reconnect, Brand Account selection and cross-tenant denial. | CV-03 contract |
| CV-06 · Verify, upload and reconcile | Validate existing provider IDs, make one delivery per approved channel and immutable source, persist resumable sessions and outcomes, and add private-first visibility transitions. Test two-channel partial failure, duplicate submissions, consent revocation, concurrent pricing change, ambiguous success, quota exhaustion and external visibility drift. | CV-02, CV-03, CV-05 |
| CV-07 · Creator and admin UI | Add import progress and media status, price and privacy controls, optional second channel selection, and separate per-video/course release confirmation. Test accessible keyboard layout and narrow screens, including what failed and how to recover. | CV-02 through CV-06 API contracts |
| CV-08 · Pilot, release and handoff | Run affected suites, web/mobile build and synthetic staging E2E. Rehearse restoring a repo revision and its originals with the creator repo unavailable. Record exact head, draft PR, cost assumptions, activation flags, rollback and approval evidence. Keep handoff ready for Hermes. | CV-02 through CV-07 |

## Chat boundaries

Keep the active goal and integration decisions in this chat. Open a fresh implementation chat when a dependency is ready or ownership changes. Each chat starts with task IDs, the exact baseline and prerequisite heads, the relevant brief section, owned paths and acceptance criteria. Each closes with a small checkpoint and a reachable ref or patch. Link to the prior chat only for additional detail. Keep one writer per task or branch and integrate through reviewed commits.

| Chat | Work | Model |
| --- | --- | --- |
| LMS course intake and policy | CV-01–03. Own the manifest, provenance, pricing and authorization contract. | GPT-6.2 Sol High among the requested models. GPT-6.3 Astra High for architecture review if available. |
| Video providers and delivery | CV-04–06. Own protected playback, channel connection, queue and reconciliation. | GPT-6.2 Sol Medium by default, High for OAuth, access policy and remote write recovery. |
| Creator UI and release | CV-07–08. Own course import and release UX, staging and evidence. | GPT-6.2 Sol for changes, GPT-6.1 Terra for browser and mobile acceptance, GPT-6 Luna for fixtures and evidence assembly. |

Use GPT-6 Luna for bounded tasks with clear inputs and completion checks. Run deterministic validation and reporting with scripts where possible. Keep model names as routing defaults so Hermes can select the closest available equivalent. The Codex host exposes these models for new chats; availability can differ by client. [Codex model guide](https://learn.chatgpt.com/docs/models?surface=cli)
