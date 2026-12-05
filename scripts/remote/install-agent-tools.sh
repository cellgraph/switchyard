#!/usr/bin/env bash
# Runs as the agent account on the agent VM. Makes exactly the given tools the account's global
# mise tools, and removes any other tool versions mise installed.
# Usage: install-agent-tools.sh [TOOL@VERSION...]
#   TOOL@VERSION  a mise tool and its exact version, such as uv@0.9.5
set -euo pipefail
config=~/.config/mise/config.toml
mkdir -p "$(dirname "$config")"
# Group versions by tool, since enabled repositories may need different versions of one tool.
declare -A versions
names=()
for tool in "$@"; do
  [[ $tool == ?*@?* ]] || { echo "Not TOOL@VERSION: $tool" >&2; exit 1; }
  [[ -v versions[${tool%@*}] ]] || names+=("${tool%@*}")
  versions[${tool%@*}]+="\"${tool##*@}\", "
done
{
  echo '[tools]'
  for name in "${names[@]}"; do
    printf '"%s" = [%s]\n' "$name" "${versions[$name]%, }"
  done
} >"$config.new"
mv "$config.new" "$config"
mise install --yes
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
