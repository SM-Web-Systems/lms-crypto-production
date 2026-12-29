# LMS deploy and operations runbook

Single reference for health checks, environment, Docker, rate limits, and secrets hygiene.

## Health checks

### Public uptime monitor (production)

Point any external uptime monitor at:

```
https://lms.smwebsystems.com/api/v1/health
```

- Expect HTTP **200**, `Content-Type: application/json`, and a body with `"status":"ok"`. Where the monitor
  supports a keyword check, require the text `"status":"ok"` too: it also fails when the API answers but the
  database check does not.
- **Do not use `https://lms.smwebsystems.com/health` (or `/healthz`).** On the public site those paths are served
  by the web container's SPA fallback, so they return the HTML home page with 200 even when the API is down.
  Checked on 29 Dec 2026: `/health` and `/healthz` returned `text/html`; `/api/v1/health` returned
  `{"status":"ok",...,"buildSha":"71a07c4...","checks":{"db":{"status":"ok"}}}`.
- Staging uses the same path: `https://testnet-lms.smwebsystems.com/api/v1/health`.
- The server-side monitor (`scripts/lms-health-monitor.sh`, `LMS_API_URL`), the smoke test and the release
  checklist already use `/api/v1/health`.

The body is safe to expose: status, timestamp, build SHA, writer-hold state and the DB check. Nothing else.

### All health URLs

| URL | Use case |
|-----|----------|
| `GET https://lms.smwebsystems.com/api/v1/health` | **Public monitor URL** (see above). |
| `GET /health` | Direct to **LMS-Server** only (port `3001` in dev, or the `api` container internally, as the Docker healthcheck does). Not routed to the API on the public site. |
| `GET http://<edge>/health` | Only with the bundled `docker/nginx.edge.conf`, which proxies it to the API. Production's edge proxy does not, so do not rely on it there. |

Example response: `{"status":"ok","timestamp":"...","buildSha":"...","writerHold":{"active":false},"checks":{"db":{"status":"ok"}}}`.

**Do not** point load balancers only at a data-heavy route (e.g. students list); use one of the URLs above.

## Environment variables

### LMS-Server (`LMS-Server/.env`)

- **`DATABASE_PATH`** — SQLite file (default `./data/student_ms.db` in repo layout).
- **`FRONTEND_URL`** — CORS allowlist (comma-separated origins). Docker compose sets this for the API container.
- **`TRUST_PROXY`** — Set `1` or `true` behind nginx / a load balancer so rate limits use the real client IP (`X-Forwarded-For`).
- **`API_RATE_LIMIT_MAX`** / **`AUTH_RATE_LIMIT_MAX`** — Optional overrides (requests per IP per 15 minutes). See `LMS-Server/.env.example`.
- **`JWT_SECRET`** — Required for JWT authentication; app refuses to start without it. **Never commit** real `.env` (already in `LMS-Server/.gitignore`).

### LMS-Frontend

- Copy **`LMS-Frontend/.env.example`** → **`.env`** locally.
- **Browser-exposed** vars must be prefixed with `VITE_` only. Do **not** put any secret (JWT keys, API keys) in the frontend env file; secrets belong on the server.
- **`VITE_DEV_ALLOWED_HOSTS`** — Optional comma-separated extra hosts for `vite` dev/preview (e.g. tunnel domains). See `.env.example`.

### Docker Compose (repo root)

- **`LMS-final/.env`** (or `--env-file`) — Used for **build args** (e.g. `VITE_API_BASE_URL`, `BUILD_SHA`). See `.env.docker.example`.
- **`LMS-Server/.env`** — Mounted into the `api` service via `env_file`.

## Docker Compose (`docker-compose.yml`)

- **API healthcheck** — Uses `GET http://127.0.0.1:3001/health` inside the container; **`web`** waits for **`api`** to be healthy.
- **Edge nginx** — Listens on host port **80**; API is proxied under **`/api/`**; static app on **`/`**.

Typical bring-up from repo root:

```bash
docker compose up --build
```

## Git and secrets (PAT / JWT)

- **Personal access tokens**: store in a team vault (e.g. Bitwarden, cloud secrets manager). Do not paste into shell history or committed files. **Rotate** any token that may have leaked.
- **Git remotes**: use HTTPS + PAT or SSH keys per org policy; review who has access when someone leaves.
- **JWT secrets**: rotate `JWT_SECRET` by updating the server `.env` and restarting the API container. All existing sessions will be invalidated.

## `node_modules` ownership (host vs container)

- The **production `web` image** is nginx serving static files; it does not run `npm` at runtime. There is no `user: 1000:1000` on that service (nginx needs to listen on port 80 in the default image).
- If you run **`npm install` inside a container** with a **bind-mounted** project directory, files may be created as **root** and break **host** `npm` commands. Fixes:
  - Run install as your UID: `docker run --user $(id -u):$(id -g) ...`, or  
  - After the fact: `sudo chown -R "$(id -u):$(id -g)" node_modules` (from the project directory).

## Rate limiting (API)

- Configured in `LMS-Server/src/app.ts`. Defaults: production **100** API requests / 15 min / IP (auth routes stricter). Development defaults are higher; override with env vars above.
- After changing **`TRUST_PROXY`**, restart the API so limits see correct client IPs.

## SQLite schema / manual DB ops

- Prefer **server scripts** in `LMS-Server/package.json` (`db:init`, migrations) when they exist.
- For **one-off** inspection or repair on the host, use the `sqlite3` CLI against the file path in **`DATABASE_PATH`**, with a **backup copy** first. Document any manual migration in team notes so the next deploy repeats the same steps.

## Smoke tests (`scripts/smoke-test.sh`)

Post-deploy read-only health checks. Called automatically by `deploy.sh` and by the GitHub Actions deploy workflow.

**Environment variable:** `SMOKE_BASE_URL` — API base URL including the `/api/v1` prefix.

| Scenario | Command |
|----------|---------|
| Production (default) | `./scripts/smoke-test.sh` |
| Local development | `SMOKE_BASE_URL=http://localhost:3001/api/v1 ./scripts/smoke-test.sh` |
| Staging | `SMOKE_BASE_URL=https://staging.example.com/api/v1 ./scripts/smoke-test.sh` |

Default: `https://lms.smwebsystems.com/api/v1`

**Checks performed** (all unauthenticated, read-only):

1. `GET /api/v1/health` → 200
2. `GET /api/v1/health` → `.status` = `"ok"`
3. `GET /api/v1/health` → `.checks.db.status` = `"ok"`
4. `GET /api/v1/courses` → 401 (auth enforced, route alive)
5. `GET /api/v1/health` → `.buildSha` present

**Exit codes:** `0` = all pass, `1` = any failure.

**Limitation:** The root-level `/healthz` readiness probe is not checked because it is not routable through the nginx reverse proxy under `/api/v1`. Docker's container-level healthcheck handles readiness.

**Verification suite:** `./scripts/smoke-test-verify.sh` — tests URL resolution, trailing-slash handling, exit codes, and safety without making production requests.

## Vite local config

- **`LMS-Frontend/vite.config.ts`** is committed with **`server.host`**, **`preview`**, and **`allowedHosts`** (plus optional **`VITE_DEV_ALLOWED_HOSTS`**). Avoid maintaining a second, unpushed copy of this file so `git pull` stays clean.

## Build SHA Traceability

Every Docker build can embed a git commit SHA so that running containers are traceable back to source code.

### How it works

1. **`BUILD_SHA`** is passed as a Docker build arg to both `api` and `web` services.
2. The **API** writes it to `/app/BUILD_SHA` at build time; `healthCheckService.ts` reads and validates it (lowercase hex, 7–64 chars). Invalid values fall back to `"unknown"`.
3. The **frontend** receives it as `VITE_BUILD_SHA` at Vite build time; the Admin Dashboard displays both API and frontend SHAs.

### Build commands

```bash
# Both services with SHA
BUILD_SHA=$(git rev-parse HEAD) docker compose build api web

# API only
BUILD_SHA=$(git rev-parse HEAD) docker compose build api && docker compose up -d --no-deps api

# Web only
BUILD_SHA=$(git rev-parse HEAD) docker compose build web && docker compose up -d --no-deps web
```

The deploy script (`scripts/deploy.sh`) resolves `BUILD_SHA` automatically from `git rev-parse HEAD`.

### Verify

```bash
# API build SHA
curl -s https://lms.smwebsystems.com/api/v1/health | jq -r .buildSha

# Frontend build SHA — visible in the Admin Dashboard system info footer
```

### Responding to `"unknown"` buildSha

If the health endpoint returns `"unknown"`:
1. The container was built without `BUILD_SHA` (e.g. `docker compose build` without exporting the var).
2. Rebuild: `BUILD_SHA=$(git rev-parse HEAD) docker compose build api && docker compose up -d --no-deps api`
3. Verify: `curl -s http://127.0.0.1:3001/health | jq -r .buildSha`
