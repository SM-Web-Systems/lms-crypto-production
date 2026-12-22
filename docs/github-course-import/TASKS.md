# Build tasks

| ID | Work and exit condition | Depends on | Model |
| --- | --- | --- | --- |
| GCI-01 | Inspect the current auth, RBAC, course editor, storage, job conventions and compatibility tests. Lock the import schema, backup contract and role matrix. Attach the implementation checkout and record its exact base. | — | Astra or Sol high |
| GCI-02 | Add versioned template intake, stable keys, safe Markdown rendering and deterministic mapping to LMS weeks, sections and items. Validate package shape without DB or filesystem mutations. Add a contract test that imports the shipped template. | 01 | Sol, Luna for fixture copy |
| GCI-03 | Add GitHub identity linking, linked sign-in, refresh/revoke, signed-in settings and app-scoped repository listing. Exercise unlink, callback replay, wrong session, wrong user, expiry, access revocation and login denials. | 01 | Sol high |
| GCI-04 | Add organization backup adapter, durable claim/retry logic, and atomic create-draft path. Validate app permissions and that Actions is disabled in a disposable organization when available. Exercise duplicate clicks, access loss, concurrent workers and recovery after ambiguous GitHub success. | 02, 03 contracts | Sol high |
| GCI-05 | Add the creator repo picker, import action and progress with existing lecturer course creation. Add update-from-GitHub for clean drafts and show a conflict for edited or published courses. Verify keyboard and narrow viewport behavior. | 02–04 contracts | Sol, Terra for browser review |
| GCI-06 | Run synthetic server, browser and restore acceptance. Prepare a draft PR with exact evidence, staging setup, feature flag and pilot rollback procedure. | 02–05 | Sol, Terra for browser, Luna for evidence assembly |

## Chat and context plan

Keep this goal and the implementation status in the coordination chat. Use three fresh build chats when work needs a separate owner or context reset:

1. **Course package and template** owns GCI-02. Start with the manifest and course model. Deliver parser, template fixture and contract tests.
2. **GitHub identity and import backend** owns GCI-03/04. Start with the reviewed role matrix and package interface. Deliver linked auth, repository access, durable jobs and private backup adapter.
3. **Creator web flow and acceptance** owns GCI-05/06. Start with the API contract and prerequisite refs. Deliver web UI, integration evidence, restore evidence and final draft preparation.

Each chat begins with its task IDs, the short handoff, the exact base or prerequisite refs, and the files it owns. Read the brief or API contract only as needed. Put test results and decisions in Git as reviewable text. Carry a short checkpoint into a fresh chat after a milestone or ownership swap. Keep prerequisite changes in explicit commits and use a dedicated branch if two tasks run simultaneously. A chat transcript is optional context.

## Model choice

- **Planning and sensitive cross-cutting design** uses GPT-6.3 Astra high where available. GPT-6.2 Sol high is the choice if using Luna, Sol and Terra only.
- **Coding and integration** use GPT-6.2 Sol. Use high effort for identity, roles, migrations and resumable backup writes.
- **Repetitive, well-defined tasks** use GPT-6 Luna for fixtures, template copy, test result summaries and backlog updates.
- **Visual and browser acceptance** uses GPT-6.1 Terra for keyboard flows, narrow layouts and checking the creator journey against the implementation.
