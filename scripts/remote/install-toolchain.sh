#!/usr/bin/env bash
# Runs as root on the target VM. Installs a checksum-verified Node.js and pinned global npm
# packages under /opt/switchyard, and links their commands into /usr/local/bin.
# Usage: install-toolchain.sh NODE_VERSION PACKAGE@VERSION...
set -euo pipefail
node_version=$1
shift
root=/opt/switchyard
case $(uname -m) in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) echo "Unsupported architecture: $(uname -m)" >&2; exit 1 ;;
esac

if [[ $("$root/node/bin/node" --version 2>/dev/null) != "v$node_version" ]]; then
  name=node-v$node_version-linux-$arch
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  curl -fsSL -o "$work/$name.tar.xz" "https://nodejs.org/dist/v$node_version/$name.tar.xz"
  curl -fsSL -o "$work/SHASUMS256.txt" "https://nodejs.org/dist/v$node_version/SHASUMS256.txt"
  (cd "$work" && grep " $name.tar.xz\$" SHASUMS256.txt | sha256sum -c --status) ||
    { echo "Checksum mismatch for $name.tar.xz" >&2; exit 1; }
  mkdir -p "$root"
  rm -rf "${root:?}/$name"
  tar -xJf "$work/$name.tar.xz" -C "$root"
  ln -sfn "$root/$name" "$root/node"
fi

export PATH=$root/node/bin:$PATH
missing=()
for package in "$@"; do
  installed=$(npm ls -g --depth=0 --json 2>/dev/null |
    node -e 'const [n,v]=process.argv[1].split(/(?<=.)@/);const d=JSON.parse(require("fs").readFileSync(0,"utf8")).dependencies??{};process.stdout.write(d[n]?.version===v?"yes":"")' "$package")
  [[ $installed == yes ]] || missing+=("$package")
done
if ((${#missing[@]})); then npm install -g --no-fund --no-audit "${missing[@]}"; fi

for command in "$root"/node/bin/*; do ln -sfn "$command" "/usr/local/bin/$(basename "$command")"; done
