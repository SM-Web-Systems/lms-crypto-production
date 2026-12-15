# GitHub course import pilot

## Staging setup

1. Use a disposable creator repository and a dedicated staging backup organization. Keep real course materials, production credentials and production data outside the pilot.
2. Register the creator GitHub App with Metadata read and Contents read. Set the OAuth callback URL to the staging LMS API at `/api/v1/auth/github/callback`. Allow installation on selected creator repositories. Prefer expiring user tokens. Install it on the synthetic creator repository.
3. Register a separate backup GitHub App. Confirm the effective installation can create a private repository in the staging backup organization and access repositories it creates. The adapter asks for Administration write and Contents write. Review organization-wide installation access before granting it. The LMS disables Actions and verifies that policy before writing a course snapshot.
4. Configure the LMS server using the `GITHUB_COURSE_*` entries in `LMS-Server/.env.example`. Store the client secret, private key and 32-byte base64 token encryption key in the staging secret store. Configure the public HTTPS callback and frontend origin. The callback route should have a query-free reverse-proxy access log.
5. Publish the contents of [template](template/README.md) at the root of a GitHub template repository, set the repository's template flag, and supply its URL. Enable `GITHUB_COURSE_ENABLED`. Enable `GITHUB_COURSE_SIGN_IN_ENABLED` once the linked local-account sign-in test passes. Creators whose LMS sign-in is managed by AmmaWallet can link GitHub for importing from their existing LMS session.

## Acceptance and recovery

- Create a private source from the template. Use an authorized synthetic creator account, link GitHub and grant access to just the source. Import from the LMS course list. Verify the draft opens in the editor and a test learner lacks access before LMS approval.
- In GitHub, verify the backup belongs to the staging organization, is private, and has Actions disabled. Read `lms-backup.json` and compare the source ID, commit SHA and digest. Verify the backup includes only the declared course package and provenance.
- Repeat the import and confirm the same course and backup revision. Push a newer Markdown revision and import it explicitly. Verify the same draft ID, stable lesson IDs, and a new backup snapshot. Edit the LMS draft and confirm a later import reports a conflict. Mark a synthetic draft published through the staging approval flow and confirm the importer rejects an update.
- Remove the creator App's source access and disconnect the GitHub profile. Verify repository access and linked sign-in stop. Check the independently owned backup remains readable by staging operators.
- To rehearse restore, copy the manifest and declared lesson paths from a selected backup commit into a disposable creator repo. Use a disposable LMS instance or change the course code to avoid claiming the original course code. Connect the repo and import. Compare titles, lesson order and content to the recorded snapshot. An LMS database restore is a separate procedure and preserves IDs and learner state.
- If the feature must be suspended, turn off the GitHub course feature and sign-in flags. Preserve the existing LMS courses, job records and backups for review. Revoke the staging App installations if credentials or org access need to be withdrawn. Apply the organization’s course retention policy to any cleanup and record the backup repository ID before taking action.
