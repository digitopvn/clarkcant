#!/usr/bin/env bash
# Configure only the hosted Linux runner. Docker falls back to Docker Hub on a cache miss.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_OS:-} == Linux && -n ${RUNNER_TEMP:-} ]] || exit 1
config=/etc/docker/daemon.json
if sudo test -s "$config"; then sudo cat "$config"; else echo '{}'; fi |
  jq '.["registry-mirrors"] = (["https://mirror.gcr.io"] + (.["registry-mirrors"] // []) | unique)' > "$RUNNER_TEMP/daemon.json"
sudo install -D -m 0644 "$RUNNER_TEMP/daemon.json" "$config"
sudo systemctl restart docker
docker info --format '{{json .RegistryConfig.Mirrors}}'
