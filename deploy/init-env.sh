#!/bin/sh
# Creates deploy/.env from deploy/.env.example with generated passwords and the values
# this host needs (Docker socket group, worker uid/gid, workspace directory).
# It never overwrites an existing deploy/.env. Review the file afterwards: the GitHub App
# and model provider settings still need your values.
set -eu

DEPLOY_DIR=$(cd "$(dirname "$0")" && pwd)
ENV_FILE="$DEPLOY_DIR/.env"

if [ -e "$ENV_FILE" ]; then
  echo "deploy/.env already exists; not overwriting it." >&2
  exit 1
fi

secret() {
  # 32 random bytes as hex: URL-safe, so it can sit inside DATABASE_URL and REDIS_URL.
  od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
}

uid=$(id -u)
gid=$(id -g)
if [ "$uid" = "0" ]; then
  # Never run the worker as root; it would also run sandbox containers as 1000.
  uid=1000
  gid=1000
fi

case "$(uname -s)" in
  Darwin)
    # Docker Desktop: the socket inside its VM belongs to root's group.
    docker_gid=0
    ;;
  *)
    socket=${DOCKER_SOCKET:-/var/run/docker.sock}
    docker_gid=$(stat -c %g "$socket" 2>/dev/null || true)
    if [ -z "$docker_gid" ]; then
      echo "Cannot read the group of $socket; set DOCKER_GID in deploy/.env yourself." >&2
    fi
    ;;
esac

workspaces=${WORKSPACE_HOST_DIR:-"$DEPLOY_DIR/data/workspaces"}
mkdir -p "$workspaces" "$DEPLOY_DIR/secrets"
chmod 700 "$DEPLOY_DIR/secrets"
if [ "$(id -u)" = "0" ]; then chown "$uid:$gid" "$workspaces"; fi

umask 077
sed \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(secret)|" \
  -e "s|^REDIS_PASSWORD=.*|REDIS_PASSWORD=$(secret)|" \
  -e "s|^WORKSPACE_HOST_DIR=.*|WORKSPACE_HOST_DIR=$workspaces|" \
  -e "s|^CODEPILOT_UID=.*|CODEPILOT_UID=$uid|" \
  -e "s|^CODEPILOT_GID=.*|CODEPILOT_GID=$gid|" \
  -e "s|^DOCKER_GID=.*|DOCKER_GID=$docker_gid|" \
  "$DEPLOY_DIR/.env.example" > "$ENV_FILE"

echo "Wrote deploy/.env (mode 600). Next:"
echo "  1. Fill in the GitHub App and model provider settings in deploy/.env"
echo "     and put the App's private key at deploy/secrets/github-app.pem"
echo "     (or set NODE_ENV=development there for a local demo without GitHub)."
echo "  2. docker build -t codepilot/sandbox-node:22 services/sandbox-runner"
echo "  3. docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build"
