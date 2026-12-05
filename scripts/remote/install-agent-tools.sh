#!/usr/bin/env bash
# Runs as the agent account on the agent VM. Makes exactly the given tools the account's global
# mise tools, and removes any other tool versions mise installed.
# Usage: install-agent-tools.sh [TOOL@VERSION...]
#   TOOL@VERSION  a mise tool and its exact version, such as uv@0.9.5
set -euo pipefail
config=~/.config/mise/config.toml
# mise use replaces a tool's earlier versions when another tool separates them, so list each
# tool's versions together, in their given order.
mapfile -t tools < <(printf '%s\n' "$@" | awk 'NF { t = $0; sub(/@[^@]*$/, "", t); print t "\t" $0 }' |
  LC_ALL=C sort -s -t $'\t' -k1,1 | cut -f2)
# mise use only adds to a config, so start a fresh one to drop tools the list no longer names.
# --fuzzy keeps each requested version as written for the exact-version check below.
rm -f "$config"
if ((${#tools[@]})); then mise use --fuzzy --yes --path "$config" "${tools[@]}"; fi
mise prune --yes
# A version like 3.13 or latest resolves to whatever is newest, so a later provisioning could
# install something else.
mise ls --current --json | node -e '
  const tools = JSON.parse(require("fs").readFileSync(0, "utf8"));
  const loose = Object.entries(tools).flatMap(([name, versions]) =>
    versions.filter((v) => v.requested_version !== v.version)
      .map((v) => `${name}@${v.requested_version} resolved to ${v.version}`));
  if (loose.length) {
    console.error(`Pin exact versions: ${loose.join(", ")}`);
    process.exit(1);
  }'
mise ls --current
