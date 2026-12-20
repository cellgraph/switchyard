#!/usr/bin/env bash
# Runs as the engineer account on the engineer VM, after install-rex.sh and configure-engineer.sh.
# Starts the account's Rex server at boot with the pinned /usr/bin/rex, and restarts a running
# server whose version or GH_HOST differs from the configured one, since turns inherit its
# environment. A restart ends running turns, which the dispatcher retries.
# Usage: start-rex.sh VERSION GH_HOST
#   VERSION is as `rex version` prints it, such as 1.0.1-preview.1
set -euo pipefail
version=$1 gh_host=$2
rex=/usr/bin/rex

# `rex server install` over SSH from another machine copies that machine's build here and points
# the unit at it. Remove a copy that isn't the pinned version, so the unit runs the package's.
user_rex=~/.local/bin/rex
if [[ -e $user_rex && $("$user_rex" version 2>/dev/null | head -n 1) != "rex $version" ]]; then
  rm -f "$user_rex"
fi
"$rex" server install

running_version() {
  "$rex" --autostart=false whoami --json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).rex_version'
}
running_gh_host() {
  local pid
  pid=$(systemctl --user show -p MainPID --value rex.service)
  [[ $pid != 0 ]] || return 0
  sed -n 's/^GH_HOST=//p' <(tr '\0' '\n' <"/proc/$pid/environ")
}
# whoami starts a stopped server through rex.socket, so the environment check sees it running.
if [[ $(running_version) != "$version" || $(running_gh_host) != "$gh_host" ]]; then
  systemctl --user daemon-reload
  systemctl --user restart rex.service
  actual=$(running_version)
  [[ $actual == "$version" ]] ||
    { echo "Rex server runs $actual after its restart, not $version" >&2; exit 1; }
fi
