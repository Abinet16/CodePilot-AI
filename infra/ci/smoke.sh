#!/usr/bin/env bash
# Deployment smoke test: starts deploy/compose.yml from pre-built images, checks that
# every service becomes healthy and migrate exits 0, probes the health endpoints, checks
# how the API derives client IPs (TRUST_PROXY), optionally checks that worker metrics
# reach Prometheus, and tears everything down again. Used by the `smoke` job in
# .github/workflows/ci.yml; runnable locally:
#
#   CODEPILOT_IMAGE_PREFIX=codepilot CODEPILOT_VERSION=local infra/ci/smoke.sh
#
# It creates deploy/.env with deploy/init-env.sh (NODE_ENV=development: no GitHub App
# needed) and refuses to run if deploy/.env already exists. It only ever stops and removes
# its own Compose project (SMOKE_PROJECT).
#
# Environment (all optional):
#   SMOKE_PROJECT           Compose project name           (codepilot-smoke)
#   SMOKE_WEB_PORT          host port of the web container (3200; not 3100, which the e2e tests use)
#   SMOKE_API_PORT          host port of the API           (4200)
#   SMOKE_EDGE_PORT         host port of the test proxy    (8280)
#   SMOKE_PROMETHEUS_PORT   host port of Prometheus        (9290)
#   SMOKE_MONITORING=1      also start deploy/compose.monitoring.yml and check metrics
#   SMOKE_KEEP=1            leave the stack running (and deploy/.env in place) at the end
#   SMOKE_WAIT_SECONDS      how long services get to become healthy (300)
#   CODEPILOT_IMAGE_PREFIX, CODEPILOT_VERSION: the images to start (never built here)
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo_root"

project=${SMOKE_PROJECT:-codepilot-smoke}
web_port=${SMOKE_WEB_PORT:-3200}
api_port=${SMOKE_API_PORT:-4200}
edge_port=${SMOKE_EDGE_PORT:-8280}
prometheus_port=${SMOKE_PROMETHEUS_PORT:-9290}
wait_seconds=${SMOKE_WAIT_SECONDS:-300}
env_file=deploy/.env
# The shell environment wins over deploy/.env in Compose interpolation; start from the file.
unset TRUST_PROXY

files=(-f deploy/compose.yml -f infra/ci/compose.smoke.yml)
if [ "${SMOKE_MONITORING:-0}" = "1" ]; then files+=(-f deploy/compose.monitoring.yml); fi
compose() { docker compose -p "$project" "${files[@]}" --env-file "$env_file" "$@"; }

step() { printf '\n==> %s\n' "$*"; }
pass() { printf '    ok: %s\n' "$*"; }
fail() {
  printf '    FAILED: %s\n' "$*" >&2
  exit 1
}

if [ -e "$env_file" ]; then
  echo "deploy/.env already exists; the smoke test creates its own and will not touch yours." >&2
  exit 2
fi
created_secrets=0
created_data=0
[ -e deploy/secrets ] || created_secrets=1
[ -e deploy/data ] || created_data=1

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    step "Failure: service state and logs"
    compose ps -a || true
    compose logs --no-color --timestamps --tail 200 || true
  fi
  if [ "${SMOKE_KEEP:-0}" = "1" ]; then
    echo "SMOKE_KEEP=1: leaving project $project and deploy/.env in place."
  else
    step "Tearing down project $project"
    compose down -v --remove-orphans --timeout 30 || true
    rm -f "$env_file"
    if [ "$created_secrets" = 1 ]; then rm -rf deploy/secrets; fi
    if [ "$created_data" = 1 ]; then rm -rf deploy/data; fi
  fi
  exit "$status"
}
trap cleanup EXIT

# Sets KEY=VALUE in deploy/.env, replacing an existing line or appending one.
set_env() {
  local key=$1 value=$2 tmp
  tmp=$(mktemp "$env_file.XXXXXX")
  awk -v k="$key" -v v="$value" 'BEGIN { done = 0 } index($0, k "=") == 1 { print k "=" v; done = 1; next } { print } END { if (!done) print k "=" v }' "$env_file" > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$env_file"
}

step "Creating deploy/.env with deploy/init-env.sh"
./deploy/init-env.sh > /dev/null
set_env NODE_ENV development
set_env WEB_PORT "$web_port"
set_env API_PORT_HOST "$api_port"
set_env WEB_ORIGIN "http://127.0.0.1:$web_port"
set_env CODEPILOT_IMAGE_PREFIX "${CODEPILOT_IMAGE_PREFIX:-codepilot}"
set_env CODEPILOT_VERSION "${CODEPILOT_VERSION:-local}"
set_env SMOKE_EDGE_PORT "$edge_port"
set_env PROMETHEUS_PORT "$prometheus_port"
# Metrics every 5 s instead of 60 s, so the monitoring check does not wait minutes.
set_env OTEL_METRIC_EXPORT_INTERVAL 5000
# The shipped default: no X-Forwarded-For hop is trusted.
set_env TRUST_PROXY ""
pass "deploy/.env written (mode $(stat -c %a "$env_file" 2>/dev/null || stat -f %Lp "$env_file"))"

step "Validating the Compose configuration"
compose config -q
pass "docker compose config -q"

# Waits until every listed service is healthy, and migrate has exited 0.
wait_healthy() {
  local deadline=$((SECONDS + wait_seconds)) service state pending
  while :; do
    pending=""
    for service in "$@"; do
      state=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$(compose ps -a -q "$service")" 2>/dev/null || echo missing)
      case "$state" in
        healthy | running) ;;
        unhealthy | exited | dead) fail "$service is $state" ;;
        *) pending="$pending $service($state)" ;;
      esac
    done
    [ -z "$pending" ] && return 0
    [ "$SECONDS" -ge "$deadline" ] && fail "not healthy after ${wait_seconds}s:$pending"
    sleep 3
  done
}

step "Starting the stack (images ${CODEPILOT_IMAGE_PREFIX:-codepilot}/*:${CODEPILOT_VERSION:-local}, project $project)"
compose up -d --no-build
services=(postgres redis api worker web edge)
if [ "${SMOKE_MONITORING:-0}" = "1" ]; then services+=(otel-collector prometheus); fi
wait_healthy "${services[@]}"
pass "healthy: ${services[*]}"

migrate_exit=$(docker inspect -f '{{.State.Status}} {{.State.ExitCode}}' "$(compose ps -a -q migrate)")
[ "$migrate_exit" = "exited 0" ] || fail "migrate: $migrate_exit (expected exited 0)"
pass "migrate exited 0"

step "Health endpoints"
probe() {
  local url=$1 body
  body=$(curl -fsS --max-time 10 "$url") || fail "GET $url"
  case "$body" in
    *'"status":"ok"'*) pass "GET $url -> $body" ;;
    *) fail "GET $url -> $body" ;;
  esac
}
probe "http://127.0.0.1:$api_port/api/health"
probe "http://127.0.0.1:$api_port/api/health/live"
probe "http://127.0.0.1:$web_port/api/health"
probe "http://127.0.0.1:$web_port/api/health/live"
probe "http://127.0.0.1:$edge_port/api/health"
# The worker's health endpoint listens on loopback inside its container only.
worker_health=$(compose exec -T worker node -e '
  fetch("http://127.0.0.1:" + (process.env.WORKER_HEALTH_PORT || 4001) + "/health")
    .then(async (r) => { console.log(r.status, await r.text()); process.exit(r.ok ? 0 : 1); })
    .catch((e) => { console.log(String(e)); process.exit(1); });') || fail "worker /health: $worker_health"
pass "worker GET /health -> $worker_health"

# ------------------------------------------------------------------ client IPs
# Anonymous GET /api/auth/me answers 401 and is counted against the default limit,
# keyed by the client IP the API derives. X-RateLimit-Remaining tells whether two
# requests hit the same counter (it drops by one) or different ones.
rate_limit_path=/api/auth/me
# Prints "<limit> <remaining>" for one request, optionally with an X-Forwarded-For.
limit_and_remaining() {
  local url=$1 xff=${2:-} headers
  if [ -n "$xff" ]; then
    headers=$(curl -sS --max-time 10 -o /dev/null -D - -H "X-Forwarded-For: $xff" "$url")
  else
    headers=$(curl -sS --max-time 10 -o /dev/null -D - "$url")
  fi
  printf '%s\n' "$headers" | tr -d '\r' | awk -F': ' '
    tolower($1) == "x-ratelimit-limit" { l = $2 }
    tolower($1) == "x-ratelimit-remaining" { r = $2 }
    END { if (l == "" || r == "") exit 1; print l, r }' || fail "no X-RateLimit headers from $url"
}
expect_same_counter() {
  local what=$1 url=$2 xff1=$3 xff2=$4 first second
  first=$(limit_and_remaining "$url" "$xff1")
  second=$(limit_and_remaining "$url" "$xff2")
  [ "${second#* }" -eq $((${first#* } - 1)) ] || fail "$what: remaining went ${first#* } -> ${second#* } (expected one shared counter)"
  pass "$what: X-Forwarded-For $xff1 then $xff2 -> remaining ${first#* } -> ${second#* } (one counter)"
}
expect_fresh_counter() {
  local what=$1 url=$2 xff=$3 result
  result=$(limit_and_remaining "$url" "$xff")
  [ "${result#* }" -eq $((${result% *} - 1)) ] || fail "$what: remaining ${result#* } of ${result% *} (expected a fresh counter)"
  pass "$what: X-Forwarded-For $xff -> remaining ${result#* } of ${result% *} (its own counter)"
}

step "Client IPs with TRUST_PROXY unset (as shipped): X-Forwarded-For is ignored"
expect_same_counter "through the web container" "http://127.0.0.1:$web_port$rate_limit_path" 203.0.113.10 203.0.113.20
expect_same_counter "directly to the API" "http://127.0.0.1:$api_port$rate_limit_path" 203.0.113.30 203.0.113.40

step "Client IPs with TRUST_PROXY=1 (one TLS proxy in front of the web container)"
TRUST_PROXY=1 compose up -d --no-build --no-deps api
wait_healthy api
# What the operator's proxy does: it tells the API (through the web container, which passes
# the header on unchanged) which client connected. Different clients, different counters.
expect_fresh_counter "proxy reports client A" "http://127.0.0.1:$web_port$rate_limit_path" 198.51.100.1
expect_fresh_counter "proxy reports client B" "http://127.0.0.1:$web_port$rate_limit_path" 198.51.100.2
# A client behind the real proxy (edge appends the address it sees) cannot pick its IP:
# whatever X-Forwarded-For it sends, it is counted as itself.
expect_same_counter "client spoofing through the proxy" "http://127.0.0.1:$edge_port$rate_limit_path" 192.0.2.1 192.0.2.2
# A different client of the same proxy (the worker container, using its Node runtime as
# the HTTP client) still gets its own counter, whatever it claims. Not the web container:
# its address is the counter the TRUST_PROXY-unset checks above already used.
other=$(compose exec -T worker node -e '
  fetch("http://edge:8080" + process.argv[1], { headers: { "x-forwarded-for": "192.0.2.1" } })
    .then((r) => console.log(r.headers.get("x-ratelimit-limit"), r.headers.get("x-ratelimit-remaining")))
    .catch((e) => { console.log(String(e)); process.exit(1); });' "$rate_limit_path") || fail "request from another client: $other"
other_limit=${other% *}
other_remaining=${other#* }
[ "$other_remaining" -eq $((other_limit - 1)) ] 2> /dev/null || fail "another client through the proxy: '$other' (expected a fresh counter)"
pass "another client through the proxy, also claiming 192.0.2.1 -> remaining $other_remaining of $other_limit (its own counter)"

# ------------------------------------------------------------------ metrics
if [ "${SMOKE_MONITORING:-0}" = "1" ]; then
  step "Metrics reach Prometheus through the collector"
  # Rules load at start; series appear after an export (5 s) plus a scrape (15 s).
  rules=$(curl -fsS "http://127.0.0.1:$prometheus_port/api/v1/rules") || fail "Prometheus rules API"
  for alert in CodePilotWorkerDown CodePilotQueueBacklogGrowing CodePilotStageFailureRateHigh CodePilotApi5xxRateHigh CodePilotTelemetryPipelineDown; do
    case "$rules" in *"\"$alert\""*) ;; *) fail "alert rule $alert not loaded" ;; esac
  done
  pass "all alert rules loaded"
  query() { curl -fsS --get --data-urlencode "query=$1" "http://127.0.0.1:$prometheus_port/api/v1/query"; }
  deadline=$((SECONDS + 120))
  for series in 'codepilot_queue_jobs{job="codepilot-worker",codepilot_queue_state="waiting"}' 'traces_span_metrics_calls_total{service_name="codepilot-api",span_kind="SPAN_KIND_SERVER"}'; do
    until result=$(query "$series") && case "$result" in *'"result":[]'*) false ;; *) true ;; esac; do
      [ "$SECONDS" -ge "$deadline" ] && fail "no samples for $series after 120 s"
      sleep 5
    done
    pass "$series present"
  done
  worker_down=$(query 'ALERTS{alertname="CodePilotWorkerDown"}')
  case "$worker_down" in *'"result":[]'*) pass "CodePilotWorkerDown is not pending or firing" ;; *) fail "CodePilotWorkerDown: $worker_down" ;; esac
fi

step "Smoke test passed"
