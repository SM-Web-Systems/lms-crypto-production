# Codex ↔ Hermes handoff

## Current checkpoint · 12 December 2026

- Goal owner: Codex. Hermes can take over from the checkpoint when credits or availability change. Keep one writer per task or branch at a time. Record who holds the task here before editing.
- Source: `SM-Web-Systems/lms-crypto-production`. Verified GitHub `main`: `5df3966ba81d0bc659bdb42e99ccd27a5838f3c7`.
- Implementation branch: `codex/github-course-import`. Worktree: `C:/Users/mrmee/.codex/worktrees/lms-github-course-import/lms-crypto-production`. The worktree was created from the verified base and attached to the goal chat. `LMS 2` is the handoff and planning workspace.
- Current scope: [Build brief](BUILD-BRIEF.md), [task list](TASKS.md), [example course template](template/README.md).
- GCI-01/02 delivered the brief, template, side-effect-free parser, stable section and lesson IDs, Markdown sanitization, and a pinned GitHub source adapter. The reader uses the linked creator's access token.
- Verified server `tsc --noEmit` and 17 tests across `github-course-source.test.ts`, `github-course-package.test.ts`, `course-import-zip.test.ts` and `course-import.test.ts`. For the shared dependency junction, Vitest ran with `--configLoader runner --no-cache`. No live GitHub App or backup was used.
- GCI-03 adds the feature-flagged, role-gated GitHub course connection to LMS profiles, PKCE and browser/session-bound callbacks, encrypted credentials with serialized refresh, linked sign-in for eligible local-login creators, and paginated installation/repository discovery. AmmaWallet-managed accounts use their existing sign-in method and can still link GitHub for imports. Disconnect invalidates sessions issued through that GitHub connection.
- GCI-03 verification: server and web type checks passed. GitHub auth, OAuth transport and account deletion passed using a mocked provider.
- GCI-04/05 add the durable, leased import worker and creator course picker. The server pins the commit, verifies source access, validates the course files, backs them up and then saves the draft. Re-selecting the source updates an active draft if it has no local changes. The feature uses platform scope or the creator's single tenant and rejects ambiguous tenant membership. Automatic review rejected a proposed refactor of the existing course-creation authorization path. The implementation uses the feature's own authorization and rechecks access before course writes.
- Verification: both application builds passed. All 1,153 web tests passed. The focused server import, authorization and schema run passed 153 tests. A Playwright Edge smoke using mock LMS API data selected a private source, started a job, then opened the fixture title and lesson in the existing editor at a 390px viewport. [Browser fixture](browser-smoke.js) can be run with Playwright CLI `run-code --filename` against Vite on loopback port 35183 and `VITE_API_BASE_URL=/api/v1`. Use a fresh browser session. Backend reconciliation, duplicate requests, draft update, local edit protection and package restore passed with synthetic data and a mocked GitHub provider.
- GCI-06 has [draft PR #366](https://github.com/SM-Web-Systems/lms-crypto-production/pull/366). The first full server run exposed an incompatibility with pre-existing AmmaWallet auth migration fixtures. The new test now installs its own fixture column and production continues to get the column from the existing SSO startup migration. The corrected server type check and all 261 tests across the nine affected server suites passed, including both GitHub entry points, existing wallet login and linking, legacy RBAC, and migrations. Use the PR's exact head for the full CI results.
- Follow [the pilot runbook](PILOT.md) for real GitHub OAuth, App installation, private organization backup and restore verification. Publish the versioned template as part of the GitHub pilot.
- Separate helpdesk work uses its existing `hermes-handoff` records. Keep feature checkpoints here to avoid overwriting the ongoing handoff.

## At every swap

**Resume command: `continue`.** In Codex, **Resume goal** has the same intent. Before editing, the incoming agent reads this handoff and the latest checkpoint in the source repo, inspects `git status --short --branch` and `git log -5 --oneline`, verifies the outgoing head and any dirty paths, and reviews the recorded diff and test evidence. Check the remote ref when a checkpoint names one. If the work is on a separate Hermes machine, the outgoing agent must leave a reachable Git ref or a shared patch or bundle with its base and head. If a checkpoint and checkout disagree, reconcile them before working.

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
