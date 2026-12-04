# The image checks run in. It holds Node and the package managers, and nothing else:
# no git credentials, no build tools beyond what Node ships, no secrets.
# Pin by digest when deploying; the tag is kept here so local builds stay simple.
FROM node:22-bookworm-slim

# npm replaces the one bundled with Node 22, whose own dependencies (pacote, sigstore,
# cross-spawn, ...) carry fixed HIGH/CRITICAL advisories. Pinned, and at least two
# weeks old when chosen, like every dependency in this repository.
ARG NPM_VERSION=11.21.3

# - Debian security updates published since the base image was built (the image scan in
#   CI fails on fixable HIGH/CRITICAL findings).
# - No setuid/setgid binaries: checks run as `node` with no-new-privileges, so they are
#   unusable anyway; removing the bit keeps it that way if a runtime flag is ever dropped.
# - corepack provides pnpm and yarn shims. The versions a project pins are downloaded
#   into /cache/corepack during the install step, the only step with network access.
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g --no-fund --no-audit "npm@${NPM_VERSION}" \
 && npm cache clean --force \
 && rm -rf /root/.npm \
 && find / -xdev -type f -perm /6000 -exec chmod ug-s {} + \
 && corepack enable \
 && mkdir -p /workspace /cache \
 && chown node:node /workspace /cache

ENV CI=true \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    NO_COLOR=1

USER node
WORKDIR /workspace
