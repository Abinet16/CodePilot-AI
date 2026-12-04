#!/bin/sh
# Scans a local container image with Trivy and fails on fixable HIGH or CRITICAL
# vulnerabilities that are not accepted in .trivyignore.yaml.
#
#   infra/ci/scan-image.sh <image> [sarif-file]
#
# With a second argument it also writes a SARIF report of the same findings (for
# GitHub code scanning). Used by .github/workflows/ci.yml and release-images.yml, and
# runnable locally with Trivy installed (see docs/deployment.md#image-scanning).
set -eu

image=${1:?usage: scan-image.sh <image> [sarif-file]}
sarif=${2:-}
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
ignorefile="$repo_root/.trivyignore.yaml"

# Same filter for the gate and the report:
#   - vulnerabilities only (secrets are kept out of images by .dockerignore; misconfig
#     checks of the Dockerfile are a separate concern);
#   - HIGH and CRITICAL, with a fix available (--ignore-unfixed): a finding nobody can fix
#     yet would only teach people to ignore the gate;
#   - minus the reviewed, expiring exceptions in .trivyignore.yaml.
set -- --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --ignorefile "$ignorefile" --no-progress

if [ -n "$sarif" ]; then
  trivy image "$@" --format sarif --output "$sarif" "$image"
fi
# The gate: a readable table in the log, non-zero exit on any finding.
trivy image "$@" --format table --exit-code 1 "$image"
