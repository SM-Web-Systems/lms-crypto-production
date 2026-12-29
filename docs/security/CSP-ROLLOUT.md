# CSP rollout: Report-Only to enforcing

The web container (`LMS-Frontend/nginx.docker.conf`) sends a strict Content-Security-Policy in **Report-Only**
mode. Browsers POST every violation to `/api/v1/csp-report`, which the API logs as `CSP violation`
(query strings and fragments are stripped).

## The switch: `LMS_CSP_MODE`

The mode is an environment variable on the **web** container, read at container start by
`/docker-entrypoint.d/40-lms-csp-mode.sh` (source `LMS-Frontend/docker/40-lms-csp-mode.sh`):

| `LMS_CSP_MODE` | Header sent | Effect |
| --- | --- | --- |
| unset, `report-only` or anything else | `Content-Security-Policy-Report-Only` | Nothing blocked, violations logged (default). |
| `enforce` | `Content-Security-Policy` | Browsers block anything outside the policy; violations still logged. |

The policy text is identical in both modes. No image rebuild is needed to flip it:

1. Set `LMS_CSP_MODE: enforce` under the `web` service's `environment` (in production, in the running overlay
   for the digest-pinned web image; `docker-compose.yml` passes `${LMS_CSP_MODE:-report-only}`).
2. Recreate the web container (`docker compose up -d web` with the same overlay). The log shows
   `lms-csp: Content-Security-Policy mode is enforce`.
3. Check: `curl -sI https://lms.smwebsystems.com/ | grep -i content-security-policy` shows
   `Content-Security-Policy:` (no `-Report-Only`).
4. Rollback: remove the variable (or set `report-only`) and recreate the web container again.

Images built before this switch existed (main 71a07c4 and older) ignore the variable and stay Report-Only.

## Already checked (19 Nov 2026, cloud, headless Chromium)

The built SPA was served with the policy **enforced**, the API proxied on the same origin, and 32 pages
visited signed out, as admin, as student and as sponsor: 0 violations.

- Signed out: `/`, `/login`, `/sign-up`, `/forgot-password`, `/verify/<id>`
- Admin: `/admin` and students, course, documents, quizzes, certificates, rewards, messages, forum, users,
  submissions, platform-credit, profile, `/settings/notifications`
- Student: `/student` and course, documents, quizzes, progress, badges, rewards, payments, messages, forum,
  profile, submissions
- Sponsor: `/sponsor`

The fixture database has no real course media, so embeds were not exercised there.

## Needs a real Safari / iPhone check before enforcing

Do these on staging with the Report-Only header live, then check the API log for `CSP violation`:

1. **Course lesson with a YouTube video** (BVC course): plays inline, fullscreen works. Covers `frame-src https:`.
2. **Lesson with an audio file and a PDF** (BVC audio and PDF items): audio plays, PDF shows in the viewer.
   Covers `media-src`, `object-src`, `frame-src blob:`.
3. **Lesson with an Office document** (Office Online embed): renders.
4. **Markdown lesson, flashcards and mind map from GitHub** (BVC course): the text loads, not "Failed to load content", and images show. Covers `connect-src https://raw.githubusercontent.com` and `img-src https:`.
5. **Sign in with AmmaWallet** (SSO round trip) on iPhone Safari: lands on the dashboard.
6. **Home-screen app on iPhone** (installed PWA): opens, web push permission prompt and a test push still work.
   Covers `worker-src 'self'` and `manifest-src 'self'`.
7. **Paystack checkout** from student payments: redirect out and back works.
8. **Certificate verify page** opened from a shared link (`/verify/<id>`), plus the share buttons.
9. **Admin course import** (ZIP, GitHub and JSON import) and a document upload.
10. **Cloudflare Web Analytics** (production only, injected by the Cloudflare proxy): no `CSP violation` for
    `static.cloudflareinsights.com` or `cloudflareinsights.com`, and page views still show in the Cloudflare dashboard.
    Covers `script-src https://static.cloudflareinsights.com` and `connect-src https://cloudflareinsights.com`.

If all pass and the log shows no `CSP violation` for a few days of normal traffic, enforce.

## Status (29 Dec 2026)

- Production (main 71a07c4) sends Report-Only; checked from a browser on the live site.
- Code read on main since the 19 Nov check: the new course video player (#386) uses a Cloudflare Stream
  `iframe` (`frame-src https:`) and presigned S3 uploads (`connect-src https://*.amazonaws.com`); Cloudflare
  analytics was added in #379. No inline scripts, `eval` or third-party script tags were found in the SPA.
- Still open: items 1-10 above on iPhone Safari, and a read of the production API log for `CSP violation`
  lines (needs server access). Item 10 can only be seen on production.

