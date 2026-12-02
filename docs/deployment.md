# Deploying CodePilot AI

This guide runs the full stack (PostgreSQL, Redis, API, worker, web dashboard) on one host with Docker Compose. Design decisions are in [ADR 0015](decisions/0015-deployment.md).

- [Quick start](#quick-start)
- [What runs](#what-runs)
- [Configuration](#configuration)
- [Migrations](#migrations)
- [Demo data](#demo-data)
- [Health checks and shutdown](#health-checks-and-shutdown)
- [Backups and restore](#backups-and-restore)
- [Upgrading](#upgrading)
- [Observability](#observability)
- [Security checklist](#security-checklist)
- [Images](#images)
- [Releases](#releases)

## Quick start

Requirements: Docker Engine 24+ with Compose v2 (or Docker Desktop), on a **dedicated host or VM** (see [the Docker socket](#the-docker-socket)). Node and pnpm are not needed on the host.

```bash
git clone <this repository> codepilot && cd codepilot
./deploy/init-env.sh                                         # writes deploy/.env with generated secrets
docker build -t codepilot/sandbox-node:22 services/sandbox-runner   # the image checks run in
docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build
```

Before the last command, edit `deploy/.env`:

- **With a GitHub App** (real use): fill in the `GITHUB_*` settings, set `WEB_ORIGIN` to the public URL, put the App's private key at `deploy/secrets/github-app.pem`, and set a model provider key. See [github-app-setup.md](api/github-app-setup.md); the callback and webhook URLs are under `WEB_ORIGIN/api/...`.
- **For a local demo without GitHub**: set `NODE_ENV=development` (the API then starts without the GitHub App and its GitHub routes return 503), start the stack, and [load the demo data](#demo-data).

Then:

```bash
docker compose -f deploy/compose.yml --env-file deploy/.env ps        # all services healthy, migrate exited 0
curl -s http://127.0.0.1:4000/api/health                               # {"status":"ok","checks":{"database":"ok","redis":"ok"}}
open http://localhost:3000                                             # the dashboard
```

The first build takes a few minutes (dependencies, the Next.js build, Debian packages). Later builds reuse the cached layers until the lockfile changes.

To save typing, `export COMPOSE_FILE=deploy/compose.yml` and use `--env-file deploy/.env`, or alias it:

```bash
alias cpc='docker compose -f deploy/compose.yml --env-file deploy/.env'
cpc logs -f worker
```

## What runs

| Service | Image | Published | Notes |
| --- | --- | --- | --- |
| `postgres` | `postgres:16-alpine` | no | Volume `pgdata` |
| `redis` | `redis:7-alpine` | no | Password, append-only file, `noeviction`; volume `redisdata` |
| `migrate` | `codepilot/api` | no | One-shot `prisma migrate deploy`; exits 0 |
| `api` | `codepilot/api` | `127.0.0.1:4000` | Starts after `migrate` succeeds and Redis is healthy |
| `worker` | `codepilot/worker` | no | Mounts the Docker socket and the workspace directory |
| `web` | `codepilot/web` | `127.0.0.1:3000` | Starts once the API is healthy; proxies `/api` to the API |

Browsers and GitHub webhooks only ever talk to the web server; it proxies `/api/*` to the API on the internal network. The API's loopback port is for health checks and operators.

App containers run as an unprivileged user with a read-only root filesystem, all capabilities dropped, `no-new-privileges`, CPU and memory limits, and rotated JSON logs. Restart policy is `unless-stopped`.

## Configuration

All configuration comes from `deploy/.env`, documented line by line in [deploy/.env.example](../deploy/.env.example). `init-env.sh` fills in:

| Variable | Value |
| --- | --- |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | 32 random bytes as hex (URL-safe, used inside `DATABASE_URL` and `REDIS_URL`) |
| `CODEPILOT_UID`, `CODEPILOT_GID` | Your user (never root): the api, migrate, and worker containers run as it, so they can read `deploy/secrets` and write the workspace directory |
| `DOCKER_GID` | The group owning the Docker socket (`stat -c %g /var/run/docker.sock`; `0` on Docker Desktop) |
| `WORKSPACE_HOST_DIR` | `deploy/data/workspaces`: task checkouts, mounted at the same path in the worker |

`DATABASE_URL`, `REDIS_URL`, and `GITHUB_APP_PRIVATE_KEY_PATH` are derived in `compose.yml`; do not set them in `deploy/.env`. Every other setting from the root [.env.example](../.env.example) (stage timeouts, patch limits, reconciliation) can be added to `deploy/.env`.

**The web image bakes in the API's address.** Next.js resolves its `/api` rewrite when the image is built. The default, `http://api:4000`, is the Compose service, so nothing needs changing for this stack. If the API lives elsewhere (another host, a Kubernetes service), set `WEB_API_ORIGIN` in `deploy/.env` and rebuild the web image (`up -d --build web`), or build it with `--build-arg API_ORIGIN=...`. The same variable is passed at run time for server-rendered pages.

**Ports.** `WEB_PORT` and `API_PORT_HOST` choose the host ports; `WEB_BIND_ADDRESS` is `127.0.0.1` so the dashboard is reachable only through a reverse proxy on the same host. Several stacks on one host need different ports and project names (`-p`).

## Migrations

`migrate` runs `prisma migrate deploy` on every `up` and exits; the API and worker wait for it to succeed. Migrations are forward-only and applied in order; an already-migrated database is a no-op. If a migration fails, `migrate` exits non-zero, the API and worker do not start, and `cpc logs migrate` shows why. Fix the cause and run `cpc up -d` again.

To run it by hand: `cpc run --rm migrate`. To see the state: `cpc run --rm migrate ./node_modules/.bin/prisma migrate status --schema ../../prisma/schema.prisma`.

## Demo data

The seed loads a demo user (`codepilot-demo`), a repository (`codepilot-demo/demo-app`), and six tasks: a plan awaiting approval, a patch ready for review after a failed check and a repair, a draft PR, failed checks, one queued, and one cancelled, with plans, diffs, check output, and model usage. GitHub ids are negative and descriptions start with `[demo]`, so it never collides with real data. Running it again resets the demo data; nothing else is touched.

```bash
cpc run --rm api node dist/demo/seed.js --session     # in the stack (NODE_ENV=development)
pnpm build && pnpm db:seed -- --session               # in a development checkout
```

`--session` prints a 24-hour session cookie for the demo user, since the demo has no GitHub sign-in: add `cp_session=<value>` for the dashboard's origin in your browser's developer tools (Application → Cookies) and reload. Anyone holding that value can read the demo data; reseeding or `--remove` revokes it.

The seed refuses to run with `NODE_ENV=production` unless given `--force`. `--remove` deletes the demo data.

The demo pull request points at a repository that does not exist. With a GitHub App configured, the worker's scheduled reconciliation logs a warning for it every `PR_RECONCILE_INTERVAL_SECONDS`; remove the demo data (`--remove`) on a real deployment.

## Health checks and shutdown

| Endpoint | Meaning | Used by |
| --- | --- | --- |
| API `GET /api/health` | Readiness: PostgreSQL and Redis answer within 2 seconds (200, else 503 with which one failed) | API `HEALTHCHECK`, the web service's start condition |
| API `GET /api/health/live` | Liveness: the process answers | Orchestrators that restart stuck processes |
| Worker `GET /health` on `WORKER_HEALTH_PORT` (4001, loopback) | PostgreSQL and Redis answer, and the worker is not shutting down | Worker `HEALTHCHECK` |
| Worker `GET /health/live` | The worker's event loop answers | |
| Web `GET /_next/static/healthcheck` | The Next.js server answers (a 404 from its static handler, without rendering pages that call the API) | Web `HEALTHCHECK` |

Responses contain only check names and `ok`/`error`, never error messages or connection strings.

**Stopping.** On `SIGTERM` (`docker stop`, `cpc down`, a redeploy):

- The API stops accepting connections, closes PostgreSQL and Redis, and flushes pending traces.
- The worker stops taking jobs and reports `stopping` (503) on its health endpoint. Running jobs get `WORKER_SHUTDOWN_TIMEOUT_SECONDS` (45 in `deploy/.env.example`) to finish; then it closes its queues, PostgreSQL, Redis, and the trace exporter, and exits. Compose waits `WORKER_STOP_GRACE_PERIOD` (60s) before killing it, so keep that longer than the drain timeout.
- A job still running at the deadline is not failed. The worker exits holding the job's lock; when the lock lapses (60 seconds), BullMQ moves the job back to the queue and the next worker resumes the task from its stored status. Every status change is a database transaction, so a task is never left half-transitioned. A job interrupted this way more than twice (`maxStalledCount`) fails, which protects against a job that crashes its worker every time.
- A sandbox container running a check at that moment keeps running until its command ends; the next worker start removes leftover sandbox containers and workspaces.

## Backups and restore

PostgreSQL holds everything that matters: users, sessions, repositories, tasks, plans, patches (including their diffs), check results, PRs, audit logs, and usage. Redis holds the job queue; after a loss, tasks that were queued or running stay in their status and can be cancelled and recreated. Workspaces are disposable.

Back up PostgreSQL with `pg_dump` from the running container (custom format, compressed):

```bash
cpc exec -T postgres pg_dump -U codepilot -d codepilot -Fc > backup-$(date +%Y%m%d-%H%M%S).dump
```

Run it on a schedule (cron or a systemd timer), copy the files off the host, encrypt them at rest (they contain diffs of private code and session hashes), and test a restore regularly.

Restore into a stopped application:

```bash
cpc stop web api worker
cpc exec -T postgres dropdb -U codepilot codepilot
cpc exec -T postgres createdb -U codepilot codepilot
cpc exec -T postgres pg_restore -U codepilot -d codepilot --no-owner < backup-YYYYMMDD-HHMMSS.dump
cpc up -d          # migrate applies any migrations newer than the backup
```

For point-in-time recovery, use a managed PostgreSQL or WAL archiving (e.g. pgBackRest) instead of the bundled container: set `DATABASE_URL` yourself by removing the `postgres` service and its `depends_on` entries from a copy of `compose.yml`.

## Upgrading

1. Read the [changelog](../CHANGELOG.md) for breaking changes and new settings.
2. Back up PostgreSQL (above).
3. Update the code (`git pull`, or a new `CODEPILOT_VERSION` for published images) and rebuild or pull: `cpc build` or `cpc pull`.
4. `cpc up -d`. Compose recreates the changed containers: `migrate` runs the new migrations first, then the API and worker start on the new schema. The worker drains running jobs as described above.
5. Check `cpc ps` and `curl http://127.0.0.1:4000/api/health`.

Migrations are written to be compatible with the previous release's code where possible, but the safe assumption is a short window where the old API and worker are stopped. To roll back, restore the backup taken in step 2 and start the previous version; Prisma migrations are not reversed automatically.

The sandbox image is separate: rebuild it (`docker build -t codepilot/sandbox-node:22 services/sandbox-runner`) when `services/sandbox-runner/Dockerfile` changes.

## Observability

Logs are JSON lines on each container's stdout (`cpc logs -f api worker`); Docker rotates them (10 MB × 5 per container). Each line carries the request, job, task, run, and stage it belongs to; see the README's *Logs and traces* section and [ADR 0011](decisions/0011-structured-logging-and-tracing.md).

To export traces, set `OTEL_EXPORTER_OTLP_ENDPOINT` in `deploy/.env` to an OTLP/HTTP collector the containers can reach, for example an OpenTelemetry Collector added to the stack (`http://otel-collector:4318`) or a hosted backend (with `OTEL_EXPORTER_OTLP_HEADERS` for its API key). Empty means tracing is off. Spans are flushed on shutdown.

Ship container logs with your platform's agent (Loki/Promtail, Vector, Fluent Bit, a cloud logging driver) by changing the `x-logging` block in `compose.yml`.

## Security checklist

Before exposing CodePilot to anyone:

- [ ] **Dedicated host.** The worker controls the host's Docker daemon (below). Nothing else of value runs on this host or VM.
- [ ] **TLS in front.** Run a reverse proxy (Caddy, nginx, Traefik) on the host that terminates TLS and forwards to `127.0.0.1:3000`. Set `WEB_ORIGIN=https://...`; session cookies then get the `Secure` flag. Do not publish the dashboard directly with `WEB_BIND_ADDRESS=0.0.0.0` except behind another TLS terminator.
- [ ] **Secrets.** `deploy/.env` is mode 600 and never committed; `deploy/secrets/` is mode 700 and holds only the GitHub App key. Database and Redis passwords are generated, not chosen. Images contain no secrets; configuration enters at run time.
- [ ] **Not published:** PostgreSQL and Redis have no host ports; the API is on loopback only. Check with `docker compose ... ps` and `ss -ltnp`.
- [ ] **GitHub App permissions** are the minimum from [github-app-setup.md](api/github-app-setup.md): Contents and Pull requests read & write, Issues and Metadata read; webhook secret set; installed only on the repositories CodePilot should touch.
- [ ] **Model provider keys** are scoped to this deployment (a separate Anthropic workspace or Gemini project) with a spending limit, on top of `TASK_TOKEN_BUDGET`.
- [ ] **Firewall.** Allow inbound 443 (and 80 for ACME) only. GitHub webhooks need HTTPS reachability of `WEB_ORIGIN`.
- [ ] **Backups** scheduled, encrypted, and restore-tested.
- [ ] **Base images pinned by digest** for production (see [Images](#images)) and rebuilt regularly for security updates.

**Rotating keys.**

| Secret | How to rotate |
| --- | --- |
| GitHub App private key | Generate a new key in the App settings, replace `deploy/secrets/github-app.pem`, `cpc up -d --force-recreate api worker`, then delete the old key on GitHub |
| GitHub client secret, webhook secret | Create the new value on GitHub, update `deploy/.env`, recreate `api`. For the webhook secret, update GitHub and `.env` together; deliveries in between fail and GitHub retries them |
| Model provider key | Create a new key, update `deploy/.env`, `cpc up -d worker`, revoke the old key |
| `POSTGRES_PASSWORD` | `cpc exec postgres psql -U codepilot -c "ALTER USER codepilot PASSWORD '<new>'"`, update `deploy/.env`, `cpc up -d` (the variable only initializes a new volume, so changing it alone does nothing) |
| `REDIS_PASSWORD` | Update `deploy/.env` and `cpc up -d`; Redis restarts with the new password, queued jobs persist in its append-only file |
| User sessions | Sign-out revokes one session. To revoke all: `cpc exec postgres psql -U codepilot -c "UPDATE sessions SET revoked_at = now() WHERE revoked_at IS NULL"` |

### The Docker socket

The worker runs checks by starting sandbox containers through the Docker CLI, so `deploy/compose.yml` mounts the host's `/var/run/docker.sock` into the worker and adds the socket's group. **Access to the Docker socket is root-equivalent on the host**: a process that can call the Docker API can start a privileged container that mounts the host's filesystem. If the worker is ever compromised (through a dependency, or a sandbox escape that reaches the worker), the host is compromised.

The sandbox containers themselves never get the socket (they run with no network, non-root, read-only, no capabilities; see the [threat model](security/threat-model.md)). The risk is the worker. Mitigations, from simplest:

1. **Dedicated host or VM** for CodePilot, with no other workloads, credentials, or network access to internal systems beyond what it needs. This is the minimum.
2. **A socket proxy** (e.g. `tecnativa/docker-socket-proxy` style) that allows only the container endpoints the worker uses. It reduces accidental misuse but cannot stop `docker run --privileged` through an allowed endpoint, so it is not a security boundary on its own.
3. **Rootless Docker** on the host, so the daemon, and anything that escapes through it, runs as an unprivileged user. Set `DOCKER_SOCKET` to the rootless socket (`$XDG_RUNTIME_DIR/docker.sock`).
4. **A separate sandbox daemon**: point the worker at a Docker daemon on another VM (`DOCKER_HOST=tcp://...` with mutual TLS) that only runs sandboxes, so compromising it does not reach the application host.
5. **A hardened runtime** for the sandbox containers (gVisor `runsc`, Kata Containers, Firecracker) on that daemon. Required before running untrusted repositories for many users.

### Pinning images by digest

The Dockerfile and Compose file pin base images by tag (`node:22-bookworm-slim`, `docker:29.9.3-cli`, `postgres:16-alpine`, `redis:7-alpine`). Tags move when upstream publishes security updates. For reproducible production builds, pin digests and update them deliberately:

```bash
docker buildx imagetools inspect node:22-bookworm-slim --format '{{json .Manifest.Digest}}'
docker compose -f deploy/compose.yml --env-file deploy/.env build \
  --build-arg NODE_IMAGE=node:22-bookworm-slim@sha256:<digest> \
  --build-arg DOCKER_CLI_IMAGE=docker:29.9.3-cli@sha256:<digest>
```

and set `POSTGRES_IMAGE=postgres:16-alpine@sha256:<digest>` and `REDIS_IMAGE=redis:7-alpine@sha256:<digest>` in `deploy/.env`. To pin published CodePilot images by digest, set `image: ghcr.io/<owner>/codepilot/api@sha256:<digest>` (and likewise for `migrate`, `worker`, `web`) in a Compose override file passed with a second `-f`.

## Images

`infra/docker/Dockerfile` builds all three from the repository root (`.dockerignore` keeps `node_modules`, build output, `.env` files, keys, and git history out of the context):

```bash
docker build -f infra/docker/Dockerfile --target api    -t codepilot/api .
docker build -f infra/docker/Dockerfile --target worker -t codepilot/worker .
docker build -f infra/docker/Dockerfile --target web    -t codepilot/web --build-arg API_ORIGIN=http://api:4000 .
```

| Image | Contents | Size (linux/arm64, on disk / compressed, measured 2026-12-02) |
| --- | --- | --- |
| `codepilot/api` | Node 22 slim, OpenSSL, tini, the API's production `node_modules` (incl. Prisma CLI for migrations), the schema and migrations | 797 MB / 179 MB |
| `codepilot/worker` | As above plus git and the static Docker CLI | 985 MB / 229 MB |
| `codepilot/web` | Node 22 slim, tini, the Next.js standalone server and static assets | 478 MB / 107 MB |

Every runtime image runs as `node` (uid 1000; the Compose file overrides the uid for api, migrate, and worker), has `tini` as PID 1 to forward signals and reap child processes, and has a `HEALTHCHECK` using a small Node script (no curl in the image). Most of the API and worker size is the Prisma client and engines.

## Releases

Releases are cut by a maintainer:

1. Move the `Unreleased` section of the changelog under the new version and date.
2. Tag the commit: `git tag -s v1.0.0 -m "CodePilot AI 1.0.0" && git push origin v1.0.0`.
3. `.github/workflows/release-images.yml` builds the three images and pushes `ghcr.io/<owner>/codepilot/{api,worker,web}` tagged `1.0.0`, `1.0`, `latest`, and `sha-<commit>`, with provenance and an SBOM, using only `GITHUB_TOKEN`.
4. To deploy published images instead of building: set `CODEPILOT_IMAGE_PREFIX=ghcr.io/<owner>/codepilot` and `CODEPILOT_VERSION=1.0.0` in `deploy/.env`, then `cpc pull && cpc up -d --no-build`. Published web images proxy to `http://api:4000`.

Pull requests build all three images in CI without pushing, so a broken Dockerfile is caught before release.
