#!/bin/sh
# Chooses how the web container sends the SPA's Content-Security-Policy, from LMS_CSP_MODE:
#   report-only (default, also when unset or unknown): Content-Security-Policy-Report-Only. Nothing is blocked;
#                browsers POST each violation to /api/v1/csp-report and the API logs "CSP violation".
#   enforce:     Content-Security-Policy. Browsers block anything outside the policy.
# The policy text is the same in both modes (LMS-Frontend/nginx.docker.conf). The nginx image runs every
# /docker-entrypoint.d/*.sh before nginx starts, so the mode takes effect on container start or restart.
# See docs/security/CSP-ROLLOUT.md.
set -u
conf="${LMS_NGINX_CONF:-/etc/nginx/conf.d/default.conf}"
mode="${LMS_CSP_MODE:-report-only}"

case "$mode" in
  enforce)
    from='add_header Content-Security-Policy-Report-Only "'
    to='add_header Content-Security-Policy "'
    ;;
  report-only)
    from='add_header Content-Security-Policy "'
    to='add_header Content-Security-Policy-Report-Only "'
    ;;
  *)
    echo "lms-csp: unknown LMS_CSP_MODE '$mode'; using report-only" >&2
    mode=report-only
    from='add_header Content-Security-Policy "'
    to='add_header Content-Security-Policy-Report-Only "'
    ;;
esac

# A failed rewrite (for example a read-only file system) must not stop the site: nginx starts with the file as it is.
if ! sed -i "s|$from|$to|" "$conf" 2>/dev/null; then
  echo "lms-csp: could not rewrite $conf; CSP mode left as built (Report-Only)" >&2
  exit 0
fi
echo "lms-csp: Content-Security-Policy mode is $mode"
exit 0
