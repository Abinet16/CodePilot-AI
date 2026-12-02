# ADR 0015: Container images and single-host deployment

- Status: Accepted
- Date: 2026-12-02

## Context

Until now CodePilot ran only from a development checkout: `pnpm dev`, dev PostgreSQL and Redis from `docker-compose.yml` with public credentials, and migrations applied by hand. A release needs the whole stack to start with one command on a fresh machine, with migrations applied on deploy, health checks an orchestrator can use, configuration from the environment, and images CI can build and publish.

Two properties of the system shape the deployment:

- **The worker starts Docker containers.** Checks run through the Docker CLI against a Docker daemon (ADR 0007). Whoever can talk to that daemon is root on its host.
- **The worker bind-mounts workspace paths into those containers.** The daemon resolves bind-mount sources on its own host, not inside the worker's container.

## Decision

1. **One multi-stage Dockerfile (`infra/docker/Dockerfile`) with a target per app** (`api`, `worker`, `web`). The shared stages install once: `pnpm fetch` from the lockfile alone (a cached layer until dependencies change), then `pnpm install --frozen-lockfile --offline`, Prisma generation, and the package builds. Each app stage then rebuilds `node_modules` with `--prod --filter <app>...` from the same lockfile and deletes sources, tests, and the other apps. `pnpm deploy` was tried first: the non-legacy mode needs `injectWorkspacePackages` for the whole workspace (which breaks the development watch loop), and the legacy mode re-resolves dependencies instead of following the lockfile.
2. **Runtime images are `node:22-bookworm-slim`, run as `node` (uid 1000), with `tini` as PID 1** and no `.env`, keys, build tools, or package manager. Debian rather than Alpine because Prisma's engines and Next.js are tested against glibc. Base images are pinned by tag; production deployments pin digests (see `docs/deployment.md`).
3. **Migrations are a one-shot `migrate` service** running `prisma migrate deploy` from the API image. The API and worker start only after it exits successfully, so no app ever runs against an older schema, and two app replicas never race to migrate. The Prisma CLI is a production dependency of the API for this reason.
4. **Health: readiness and liveness are separate.** `GET /api/health` (PostgreSQL and Redis) gates the web container and is the API's Docker health check; `GET /api/health/live` only says the process answers. The worker, which serves no HTTP, gets a tiny endpoint on `WORKER_HEALTH_PORT` bound to loopback: Docker runs `HEALTHCHECK` inside the container, so nothing outside needs to reach it. The images carry a 30-line Node health-check script instead of curl.
5. **Graceful shutdown.** The API flushes traces through a Nest shutdown hook (Nest re-raises the signal, so `beforeExit` never fired). The worker stops taking jobs, waits up to `WORKER_SHUTDOWN_TIMEOUT_SECONDS` for running ones, then closes its connections and exits. A job still running at the deadline is abandoned, not failed: its lock lapses and BullMQ hands it to the next worker, where the pipeline resumes from the task's stored status. Compose's `stop_grace_period` is longer than the drain timeout.
6. **Single-host Compose (`deploy/compose.yml`) is the supported deployment.** PostgreSQL and Redis are not published and Redis requires a password; the dashboard binds to loopback for a TLS reverse proxy; the API is published on loopback only; app containers have read-only root filesystems, no capabilities, `no-new-privileges`, resource limits, and log rotation. `deploy/init-env.sh` generates the secrets and host-specific values.
7. **The worker mounts the Docker socket, and the deployment says so loudly.** The alternatives (Docker-in-Docker, a remote daemon over TLS, rootless Docker, gVisor or Kata as the sandbox runtime) are all compatible with the worker's `docker` CLI calls and are documented as hardening, but none works out of the box on every host. Workspaces live in a host directory mounted at the same path in the worker, so paths the worker passes to `docker run` mean the same thing to the daemon.
8. **The web image bakes in the API origin.** Next.js resolves rewrites at build time, so `/api` → `API_ORIGIN` is a build argument (default `http://api:4000`, the Compose service). Server-rendered pages read `API_ORIGIN` at run time.
9. **CI builds all three images on every pull request without pushing**; a separate workflow publishes them to GHCR on `v*` tags with `GITHUB_TOKEN`, provenance, and an SBOM. Actions are pinned to commit SHAs.

## Consequences

- `docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build` starts everything, in order, on a fresh host with Docker.
- The worker container is as privileged as root on its host. CodePilot must run on a dedicated host or VM with nothing else of value on it; for untrusted repositories at scale, the sandbox needs a hardened runtime (ADR 0007, threat model).
- On disk the API image is about 800 MB, the worker 990 MB (git and the Docker CLI), and the web 480 MB (180, 230, and 110 MB compressed). Most of the API and worker is the Node base image and the Prisma client, CLI, and engines; it is the first thing to trim if pulls get slow.
- Changing where the web server finds the API means rebuilding the web image.
- Kubernetes or another orchestrator can reuse the images and health endpoints as they are; manifests are out of scope.
