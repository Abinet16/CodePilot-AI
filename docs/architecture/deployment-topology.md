# Deployment topology and trust boundaries

What runs where in the supported deployment (`deploy/compose.yml`, one host), which network each part is on, which secrets each part holds, and where the trust boundaries are. Operating instructions are in [docs/deployment.md](../deployment.md); the decisions are in [ADR 0015](../decisions/0015-deployment.md) and [ADR 0007](../decisions/0007-sandboxed-checks-and-bounded-repair.md); the threats are in the [threat model](../security/threat-model.md).

## Containers, networks, and ports

```mermaid
flowchart TB
  user[Browser] -- "HTTPS 443" --> proxy
  ghin[GitHub webhooks] -- "HTTPS 443" --> proxy

  subgraph host ["Deployment host or VM (dedicated)"]
    proxy["TLS reverse proxy (operator-provided, not in compose.yml)"]
    daemon["Host Docker daemon"]
    sock[/"/var/run/docker.sock"/]
    wsdir[("WORKSPACE_HOST_DIR (deploy/data/workspaces)")]
    secrets[("deploy/secrets/github-app.pem, read-only mount")]

    subgraph net ["Compose project network (default bridge network, one for all services)"]
      web["web :3000 (published 127.0.0.1:3000 by default)"]
      api["api :4000 (published 127.0.0.1:4000)"]
      worker["worker (health :4001 on loopback inside the container, not published)"]
      migrate["migrate (one-shot, exits)"]
      pg[("postgres :5432 (not published), volume pgdata")]
      redis[("redis :6379 (not published, password, append-only), volume redisdata")]
    end

    subgraph sbx ["Sandbox containers (started by the host daemon, not on the Compose network)"]
      install["install step: --network bridge (Docker's default bridge)"]
      checks["each check: --network none"]
    end
  end

  proxy --> web
  web -- "/api proxy and server-side fetch, http://api:4000" --> api
  api --> pg
  api --> redis
  migrate --> pg
  worker --> pg
  worker --> redis
  worker -- "docker CLI" --> sock --> daemon
  daemon --> install
  daemon --> checks
  worker -- "same path in and out of the container" --- wsdir
  install -- "/workspace, /cache bind mounts" --- wsdir
  checks -- "/workspace, /cache bind mounts" --- wsdir
  api -. reads .- secrets
  worker -. reads .- secrets

  api -- "HTTPS: github.com OAuth, api.github.com" --> gh[(GitHub)]
  worker -- "HTTPS: git fetch/push to github.com, api.github.com" --> gh
  worker -- HTTPS --> llm["Model provider: api.anthropic.com, generativelanguage.googleapis.com, or OLLAMA_BASE_URL"]
  install -- "package registries (no allowlist today)" --> internet((Internet))
  api -. "optional OTLP/HTTP: traces, metrics" .-> otel["OpenTelemetry Collector (optional overlay, or your backend)"]
  otel -. "scraped" .- prom["Prometheus + alert rules (optional overlay)"]
  worker -. "optional OTLP/HTTP" .-> otel
```

| Service | Image | Listens | Published on the host | Mounts |
| --- | --- | --- | --- | --- |
| `postgres` | `postgres:16-alpine` | 5432 | no | volume `pgdata` |
| `redis` | `redis:7-alpine` | 6379 | no | volume `redisdata` |
| `migrate` | `codepilot/api` | nothing | no | none |
| `api` | `codepilot/api` | 4000 | `127.0.0.1:${API_PORT_HOST:-4000}` | `deploy/secrets` → `/run/secrets/codepilot` (read-only) |
| `worker` | `codepilot/worker` | 4001 on loopback (health only) | no | `deploy/secrets` (read-only), `WORKSPACE_HOST_DIR` at the same path, the Docker socket |
| `web` | `codepilot/web` | 3000 | `${WEB_BIND_ADDRESS:-127.0.0.1}:${WEB_PORT:-3000}` | none |
| sandbox container | `codepilot/sandbox-node:22` (`SANDBOX_IMAGE`), or the released `ghcr.io/<owner>/codepilot/sandbox-node` | nothing | no | the task checkout at `/workspace`, a per-verification cache at `/cache`; size-limited `/tmp` tmpfs |
| `otel-collector` (monitoring overlay only) | `otel/opentelemetry-collector-contrib` | 4318 (OTLP/HTTP), 8889 (Prometheus exporter) | no | `infra/monitoring/otel-collector.yaml` (read-only) |
| `prometheus` (monitoring overlay only) | `prom/prometheus` | 9090 | `127.0.0.1:${PROMETHEUS_PORT:-9090}` | `infra/monitoring/prometheus.yml` and `alerts.yml` (read-only), volume `promdata` |

Facts worth knowing:

- **One Compose network.** `compose.yml` declares no `networks:`, so every service joins the project's default network. There is no network segmentation between services: the web container could open a connection to PostgreSQL. What protects PostgreSQL and Redis is that they are not published on the host and require passwords.
- **Sandbox containers are not Compose services.** The worker starts them on the host daemon with `docker run`, so they are outside the Compose network. Checks run with `--network none`. The install step runs on Docker's default `bridge` network, with outbound internet access and no registry allowlist yet (planned: [roadmap](../DEVELOPMENT-ROADMAP.md), Day 4).
- **Bind mounts are resolved by the host daemon.** That is why `WORKSPACE_ROOT` in the worker equals `WORKSPACE_HOST_DIR` on the host: the path the worker passes to `docker run --mount` means the same directory to the daemon.
- **Ingress is one origin.** Browsers and GitHub webhooks reach only the web server (through the operator's TLS proxy); Next.js proxies `/api/*` to `http://api:4000`. The API's loopback port is for health checks and operators.
- **Client IPs cross two proxies, and only one of them records anything.** The Next.js `/api` proxy passes `X-Forwarded-For` on unchanged and adds no hop, so the API always sees the web container as the socket address and whatever the TLS proxy (or, without one, the client) put in the header. `TRUST_PROXY` empty (the default) ignores the header: no spoofing, but all anonymous clients share the web container's rate-limit counters. `TRUST_PROXY=1` trusts exactly one hop, which is right only when a TLS proxy that sets the header is the sole path to the web port. Details and the smoke-test evidence: [deployment.md](../deployment.md#client-ips-behind-proxies).
- **Monitoring is an optional overlay.** `deploy/compose.monitoring.yml` adds `otel-collector` (OTLP/HTTP in on 4318, not published) and `prometheus` (published on `127.0.0.1:9090`) to the same network and sets `OTEL_EXPORTER_OTLP_ENDPOINT` for api and worker. Telemetry carries span names, route templates, statuses, and counts, never task content or credentials ([ADR 0011](../decisions/0011-structured-logging-and-tracing.md), [ADR 0020](../decisions/0020-worker-metrics.md)); the collector and Prometheus hold no secrets. Without the overlay nothing is exported.
- **App containers are hardened**: non-root user (`CODEPILOT_UID:CODEPILOT_GID`; the web image's own `node` user), read-only root filesystem, `cap_drop: ALL`, `no-new-privileges`, CPU and memory limits, log rotation.

## Who holds which secret

| Secret | Where it lives | Read by (in code) | Present in the environment of |
| --- | --- | --- | --- |
| `POSTGRES_PASSWORD` | `deploy/.env` | postgres (init); api, worker, migrate through `DATABASE_URL` | postgres, migrate, api, worker |
| `REDIS_PASSWORD` | `deploy/.env` | redis (`--requirepass`, on its command line); api, worker through `REDIS_URL` | redis, migrate, api, worker |
| GitHub App private key | file `deploy/secrets/github-app.pem`, mounted read-only | api and worker (mint installation tokens) | not an env var; the file is mounted in api and worker only |
| `GITHUB_CLIENT_SECRET` | `deploy/.env` | api (OAuth code exchange) | migrate, api, worker |
| `GITHUB_WEBHOOK_SECRET` | `deploy/.env` | api (HMAC verification) | migrate, api, worker |
| `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` | `deploy/.env` | worker only | migrate, api, worker |
| Installation tokens | minted on demand, in worker or API memory only, never persisted or enqueued | api, worker | nowhere (passed to git as a `GIT_CONFIG_*` header, scoped to github.com) |
| GitHub user OAuth token | memory, for the duration of the sign-in callback, then discarded | api | nowhere |
| Session tokens | the browser's `cp_session` cookie; only the SHA-256 hash is in PostgreSQL | api | nowhere |

The "present in the environment" column is wider than the "read by" column because `migrate`, `api`, and `worker` share the `x-app` anchor, which loads the whole `deploy/.env` file. Each service reads only its own settings, but a compromise of any of the three exposes every value in that file. The web container does not load `deploy/.env`; it gets only `API_ORIGIN`. Sandbox containers get a fixed environment from `sandboxEnvironment()` in `services/sandbox-runner` (CI flags, `PATH`, cache locations) and nothing from the worker. How stored credentials must be handled in future is in [ADR 0018](../decisions/0018-credentials-at-rest.md).

## Trust boundaries

```mermaid
flowchart LR
  subgraph untrusted ["Untrusted"]
    internet[Browsers and the internet]
    repo[Repository content, issues, check output]
    model[Model output]
  end
  subgraph verified ["Verified at the edge"]
    ghwh[GitHub webhooks: HMAC before parsing]
    sess[Signed-in users: session hash, access from GitHub]
  end
  subgraph app ["Application trust zone (shared env file, one network)"]
    web2[web]
    api2[api]
    worker2[worker]
    data[(PostgreSQL, Redis)]
  end
  subgraph root ["Root-equivalent on the host"]
    daemon2[Docker daemon via the worker's socket]
  end
  subgraph contained ["Contained, holds nothing"]
    box[Sandbox containers]
  end

  internet --> web2
  ghwh --> api2
  sess --> api2
  repo -- "fenced as untrusted, never executed outside a sandbox" --> worker2
  model -- "schema, path policy, plan conformance, human approval" --> worker2
  worker2 --> daemon2 --> box
```

| Boundary | What crosses it | Control |
| --- | --- | --- |
| Internet → web/api | Browser requests, GitHub webhooks | TLS proxy; same-origin `/api` proxy; `SameSite=Lax` session cookie; JSON-only bodies; webhook HMAC over the raw body; authorization through `repository_access` on every route; rate limits per user or per client IP, with `X-Forwarded-For` believed only for the hops `TRUST_PROXY` names |
| Repository and model text → worker | Source, issues, reviewer notes, check output; model answers | Fenced in `<untrusted-NONCE>` blocks; structured output validated by Zod; path, command, and branch policies; human gates before code is written and before anything is pushed |
| Worker → Docker daemon | `docker run` with a validated command profile | The worker holds the socket, so this boundary is **root-equivalent**: the worker's integrity is the host's integrity. Accepted for a single-team deployment on a dedicated host ([threat model](../security/threat-model.md)) |
| Daemon → sandbox container | Repository code, tests, install scripts (scripts disabled by policy) | One container per command: non-root, read-only root, `--cap-drop ALL`, `no-new-privileges`, memory, CPU, pids, open-file, and time limits, no credentials, no socket; checks without network |
| Sandbox → kernel | Syscalls from hostile code | A standard container runtime only. A kernel or runtime escape reaches the host, which is why nothing else of value runs there. A hardened runtime (gVisor, Kata, Firecracker) is required before untrusted repositories at scale |
| Worker/API → GitHub, model provider | Installation tokens, repository code in prompts | HTTPS only; tokens never in URLs, argv, logs, or the database; the model provider is an explicit operator choice (`MODEL_PROVIDER`) |

Known gaps on this page are listed with owners in the [roadmap's accepted risks](../DEVELOPMENT-ROADMAP.md#known-accepted-risks).
