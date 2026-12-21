#!/usr/bin/env bash
# Runs as root on the engineer VM. Installs a checksum-verified OpenCode release under
# /opt/switchyard and links its command into /usr/local/bin. OpenCode 2 isn't published to npm,
# and its install script installs into one account's home and only OpenCode 1.
# Usage: install-opencode.sh VERSION
#   VERSION is as `opencode --version` prints it, without the v, such as 2.6.6
set -euo pipefail
version=$1
root=/opt/switchyard/opencode-v$version
case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

if [[ $("$root/opencode" --version 2>/dev/null) != "opencode v$version" ]]; then
  name=opencode-linux-$arch.tar.gz
  base=https://github.com/anomalyco/opencode/releases/download/v$version
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  curl -fsSL -o "$work/$name" "$base/$name"
  curl -fsSL -o "$work/SHA256SUMS" "$base/SHA256SUMS"
  (cd "$work" && grep " $name\$" SHA256SUMS | sha256sum -c --status) ||
    { echo "Checksum mismatch for $name" >&2; exit 1; }
  rm -rf "$root"
  mkdir -p "$root"
  tar -xzf "$work/$name" -C "$root" opencode
fi
ln -sfn "$root/opencode" /usr/local/bin/opencode
