#!/usr/bin/env bash
# Runs as the agent account on the agent VM. Makes exactly the given tools the account's global
# mise tools, and removes any other tool versions mise installed.
# Usage: install-agent-tools.sh [TOOL@VERSION...]
#   TOOL@VERSION  a mise tool and its exact version, such as uv@0.9.5
set -euo pipefail
config=~/.config/mise/config.toml
# mise use keeps only the last version when one tool is spelled two ways, as in jq and
# aqua:jqlang/jq, so name each by its backend. It also replaces a tool's earlier versions when
# another tool separates them, so move each tool's later entries up to its first.
backends=()
for tool in "$@"; do backends+=("$(mise tool --backend "${tool%@*}")@${tool##*@}"); done
mapfile -t tools < <(printf '%s\n' "${backends[@]}" | awk 'NF { t = $0; sub(/@[^@]*$/, "", t)
  if (!(t in group)) order[++n] = t
  group[t] = group[t] $0 "\n" } END { for (i = 1; i <= n; i++) printf "%s", group[order[i]] }')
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
