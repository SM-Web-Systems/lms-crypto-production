# Course video handoff · Codex ↔ Hermes

## Checkpoint · 12 December 2026

- **Coordination** — Codex goal is active in the LMS 2 chat. [Build Brief](COURSE-VIDEO-BUILD-BRIEF.md) and [task plan](COURSE-VIDEO-TASKS.md) are the current proposal and acceptance criteria. The feature scope includes code, review and synthetic verification. Check the latest claims before editing.
- **Upstream** — `SM-Web-Systems/lms-crypto-production`, [draft PR #366](https://github.com/SM-Web-Systems/lms-crypto-production/pull/366), branch `codex/github-course-import`, local head `5df2dc30c683476023a747466bbad1a6416ac9eb` observed clean. The implementation worktree is `C:/Users/mrmee/.codex/worktrees/lms-github-course-import/lms-crypto-production`. At planning time GitHub reported the PR open and draft. Re-read the PR head and CI before choosing a stacked feature base. The existing [import handoff](HANDOFF.md) owns PR #366.
- **Code mapping** — Start with `LMS-Server/src/services/githubCoursePackage.ts`, `githubCourseImportJobs.ts`, `courseAccessService.ts`, `courseContentService.ts`, and the scoped approval routes in `LMS-Server/src/routes/courses.ts`. `mediaPlayService.ts` records analytics. Check learner exposure in `LMS-Frontend` and `LMS-Mobile` before extending media responses. Check existing pricing routes and paid certificate tiers before adding pricing controls.
- **Course source** — The GitHub connector found the private LMS repo. Installed repository searches for Course Uploads and a direct lookup of `SM-Web-Systems/Course-Uploads` did not resolve the requested repo. Obtain the exact owner/name URL and read or selected-app access for a synthetic fixture. The feature can progress with the shipped template while that is pending. For the live staging proof, confirm two test channels, staging OAuth configuration and a protected-video test account. Keep credentials in the authorized secret store.
- **Feature worktree** — `codex/lms-course-video` was created at the prerequisite head in `C:/Users/mrmee/.codex/worktrees/lms-course-video/lms-crypto-production` and attached to the coordination chat. The branch is stacked on the GitHub import work pending the upstream merge. Use the current remote branch head when it is reachable. Confirm local status before changing anything.
- **CV-02 checkpoint, Codex → Hermes** — The opt-in v2 package parser validates ID-only YouTube and private asset references, preserves v1 items and stable IDs, supports video-only lessons, and leaves source IDs out of course sections. The synthetic [v2 fixture](template/video-course.example.json) and tests cover restore, ordering, format, exclusivity, source-specific controls and the global lesson limit. Server `node node_modules/typescript/bin/tsc --noEmit` passed. Vitest with `run --configLoader runner --no-cache` passed all 18 tests in `github-course-package`, `github-course-import-jobs` and `github-course-backup`. The hosted branch contains the checkpoint and can be claimed by either agent. The import worker still accepts v1 only. CV-02 is in progress.
- **Next implementation action** — Add the storage-backed asset record and validate private asset scope, owner and immutable version before any backup write. Persist course video references atomically with the draft and record versioned original provenance in the private backup. Keep the worker opt-in until those steps are wired. Keep source IDs out of legacy learner responses and preserve v1 behavior. Confirm Course Uploads compatibility when its fixture is available.
- **Decisions to preserve** — GitHub import creates a draft. A separate user-confirmed action authorizes YouTube delivery. Explicit private first, public only for approved free content or previews. Paid core stays on entitlement-gated playback. Keep one channel binding and delivery outcome per destination. Record duplicate and ambiguous-write evidence before retrying an upload.

## Every swap

Before editing, inspect `git status --short --branch`, `git log -5 --oneline` and the remote branch or PR. Compare the checkpoint against the checkout and read its exact test evidence. Claim the task here and keep one writer per task or branch. Leave a reachable named Git ref when possible. If a branch cannot be pushed, leave a securely shared patch or bundle and record its precise base. Keep checkpoints free of credentials and real course content. Update this record before returning control. Treat a fresh chat as a new reader with no transcript.

```text
Timestamp and direction (Codex → Hermes or Hermes → Codex)
Owner and task IDs
Repo, branch, base SHA, head SHA, remote ref or draft PR
Dirty paths or shared patch location
Completed work, decisions and changed contracts
Verification commands, results and head under test
Open failures, blockers and required provider authorization
Next concrete action
```

Resume command for either agent: “Continue CV-<ID> in `SM-Web-Systems/lms-crypto-production`. Read the course video handoff, verify and claim the branch, implement the selected task, record verification and leave the next checkpoint.” In Codex, **Resume goal** returns to this integration chat. A Codex goal does not transfer automatically to another agent. Hermes picks up the recorded branch and task when it has access to the same checkpoint or Git ref.
