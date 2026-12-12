# Codex ↔ Hermes handoff

## Current checkpoint · 12 December 2026

- Goal owner: Codex. Hermes can take over from the checkpoint when credits or availability change. Keep one writer per task or branch at a time. Record who holds the task here before editing.
- Source: `SM-Web-Systems/lms-crypto-production`. Verified GitHub `main`: `5df3966ba81d0bc659bdb42e99ccd27a5838f3c7`.
- Implementation branch: `codex/github-course-import`. Worktree: `C:/Users/mrmee/.codex/worktrees/lms-github-course-import/lms-crypto-production`. The worktree was created from the verified base and attached to the goal chat. `LMS 2` is the handoff and planning workspace.
- Current scope: [Build brief](BUILD-BRIEF.md), [task list](TASKS.md), [example course template](template/README.md).
- GCI-01 and GCI-02 have a checked-in brief, template, side-effect-free parser, stable section and lesson IDs, Markdown sanitization, and a pinned GitHub source adapter. The reader uses the linked user's access token supplied by its caller. Account linking and the job integration are pending. Check the current branch head before proceeding.
- Verified server `tsc --noEmit` and 17 tests across `github-course-source.test.ts`, `github-course-package.test.ts`, `course-import-zip.test.ts` and `course-import.test.ts`. For the shared dependency junction, Vitest ran with `--configLoader runner --no-cache`. No live GitHub App or backup was used.
- GCI-03 adds the feature-flagged, role-gated GitHub course connection to LMS profiles, PKCE and browser/session-bound callbacks, encrypted credentials with serialized refresh, linked sign-in for eligible local-login creators, and paginated installation/repository discovery. AmmaWallet-managed accounts use their existing sign-in method and can still link GitHub for imports. Disconnect invalidates sessions issued through that GitHub connection.
- GCI-03 verification: server and web type checks passed. 49 server tests passed across `github-course-auth.test.ts`, `github-oauth-client.test.ts` and `account-deletion.test.ts`. The provider was mocked. Browser acceptance and real staging App validation are pending.
- Next task is GCI-04. Wire `openGitHubCourseSource` and `loadGitHubCoursePackage` to a durable job and the LMS course model. Store source installation and repository IDs in the job, use the linked user token to authorize source access at execution, and keep backup writes under the separate destination identity. Use synthetic provider requests until a staging installation is available.
- GCI-04 in progress. The organization backup adapter and three provider-mocked tests cover a private snapshot, provenance, Actions disabled before writes, retry reconciliation, and refusal to use an unrelated repository. The adapter still needs the job worker and staging verification. GitHub backup permissions and sandbox organization must be verified before any live configuration.
- Separate helpdesk work uses its existing `hermes-handoff` records. Keep feature checkpoints here to avoid overwriting the ongoing handoff.

## At every swap

1. The outgoing agent records a checkpoint using the block below. Commit coherent scoped work when possible. If there are local edits, identify their paths and how the other agent can access them. Record the exact reviewed prerequisite refs and PR head, including whether the branch is available on the remote.
2. The incoming agent checks branch, head and dirty paths, reviews the last checkpoint, and records the task claim. Inspect the exact diff and failing command before retrying work. An agent should leave the feature branch alone while the other has it claimed.
3. Keep shared checkpoints free of secrets, raw tokens and real course content. Report test evidence against the revision tested. A Codex goal stays with its chat. Hermes can resume the code from Git and this file, and Codex can reconcile the current state on return.

```text
Timestamp and direction: Codex → Hermes or Hermes → Codex
Owner and claimed task IDs:
Branch, base SHA, head SHA, worktree, remote ref or draft PR:
Dirty paths or pending patch and where to retrieve it:
Completed and changed contracts:
Verification commands, outcomes, and exact head tested:
Pending or failed checks and how to reproduce:
Blockers or decisions needed, with environment and authorization scope:
Next concrete action:
```

Suggested prompt for either agent: “Resume GCI-<ID> in `SM-Web-Systems/lms-crypto-production`. Read the current checkpoint and the matching build-brief sections. Verify the exact commit, claim the task, implement and test it, then update the same checkpoint for the next agent.”
