#!/usr/bin/env bash
# Runs as root on the dispatcher VM after the release and config are copied.
# Usage: activate-dispatcher.sh COMMIT_SHA RELEASE
set -euo pipefail
sha=$1 name=$2
root=/opt/switchyard
release=$root/releases/$sha
export PATH=$root/node/bin:$PATH CI=true

if [[ -d $release.staged ]]; then
  # Every release links its packages from one store, so a deploy downloads only what changed.
  pnpm install --dir "$release.staged" --frozen-lockfile --prod --store-dir "$root/pnpm-store"
  rm -rf "$release"
  mv "$release.staged" "$release"
fi
[[ -f $release/src/main.ts ]] || { echo "Release $sha is not staged" >&2; exit 1; }
# status and check report the release the dispatcher runs from this file.
printf '{"release": "%s", "commit": "%s"}\n' "$name" "$sha" >"$release/release.json"

id switchyard >/dev/null 2>&1 ||
  useradd --system --home-dir /var/lib/switchyard --shell /usr/sbin/nologin switchyard

cat >/etc/systemd/system/switchyard.service <<UNIT
[Unit]
Description=Switchyard dispatcher
Wants=network-online.target
After=network-online.target

[Service]
User=switchyard
Group=switchyard
StateDirectory=switchyard
Environment=SWITCHYARD_CONFIG=/etc/switchyard/config.json
ExecStart=$root/node/bin/node $root/current/src/main.ts serve
Restart=always
RestartSec=10s

[Install]
WantedBy=multi-user.target
UNIT

cat >/usr/local/bin/switchyard <<WRAPPER
#!/bin/sh
exec sudo -u switchyard SWITCHYARD_CONFIG=/etc/switchyard/config.json $root/node/bin/node $root/current/src/main.ts "\$@"
WRAPPER
chmod 0755 /usr/local/bin/switchyard

install -d -o switchyard -g switchyard -m 0755 /var/lib/switchyard
# Rex reaches the engineer VM over SSH with this key. The environment authorizes it there.
key=/var/lib/switchyard/.ssh/id_ed25519
install -d -o switchyard -g switchyard -m 0700 /var/lib/switchyard/.ssh
[[ -f $key ]] || sudo -u switchyard ssh-keygen -q -t ed25519 -N '' -C switchyard-dispatcher -f "$key"
echo "Dispatcher SSH key: $(cat "$key.pub")"
ln -sfn "$release" "$root/current.next"
mv -T "$root/current.next" "$root/current"
systemctl daemon-reload
systemctl enable --quiet switchyard
systemctl restart switchyard
sleep 2
systemctl is-active --quiet switchyard || { journalctl -u switchyard -n 20 --no-pager; exit 1; }
# A sweep that reaches GitHub through the configured URL proves the deploy works end to end.
switchyard reconcile
