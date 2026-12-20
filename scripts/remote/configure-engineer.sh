#!/usr/bin/env bash
# Runs as the engineer account on the engineer VM, which needs passwordless sudo.
# Usage: configure-engineer.sh GIT_URL GH_HOST GIT_USER_NAME GIT_USER_EMAIL CLAUDE_RETENTION_DAYS
#   GIT_URL                base URL that replaces https://github.com/ for git, e.g. a
#                          credential-adding proxy
#   GH_HOST                host the gh CLI talks to
#   CLAUDE_RETENTION_DAYS  days Claude Code keeps its sessions before removing them itself
set -euo pipefail
git_url=$1 gh_host=$2 git_name=$3 git_email=$4 claude_days=$5

command -v git >/dev/null && command -v gh >/dev/null ||
  { sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq git gh; }

# Engineers run in Rex blocks started by the systemd user manager, and in SSH sessions.
# Give both the same environment.
environment=("GH_HOST=$gh_host" "DISABLE_AUTOUPDATER=1")
for entry in "${environment[@]}"; do
  key=${entry%%=*}
  sudo sed -i "/^$key=/d" /etc/environment
  echo "$entry" | sudo tee -a /etc/environment >/dev/null
done
mkdir -p ~/.config/environment.d
printf '%s\n' "${environment[@]}" >~/.config/environment.d/switchyard.conf
systemctl --user set-environment "${environment[@]}" 2>/dev/null || true

# Remove rules that point https://github.com/ at a previous GIT_URL, which git would keep using.
mapfile -d '' rules < <(git config --global --null --get-regexp '^url\..*\.insteadof$' || true)
for rule in "${rules[@]}"; do
  key=${rule%%$'\n'*} url=${key#url.} url=${url%.insteadof}
  if [[ ${rule#*$'\n'} == https://github.com/ && $url != "$git_url" ]]; then
    git config --global --fixed-value --unset-all "url.$url.insteadOf" https://github.com/
  fi
done
git config --global --replace-all url."$git_url".insteadOf https://github.com/
git config --global user.name "$git_name"
git config --global user.email "$git_email"
sudo loginctl enable-linger "$(id -un)"

# Claude Code removes sessions older than cleanupPeriodDays when it starts. Keep other settings.
mkdir -p ~/.claude
node -e '
  const fs = require("node:fs");
  const [path, days] = process.argv.slice(1);
  const settings = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : {};
  settings.cleanupPeriodDays = Number(days);
  fs.writeFileSync(path, JSON.stringify(settings, null, 2) + "\n");
' ~/.claude/settings.json "$claude_days"
