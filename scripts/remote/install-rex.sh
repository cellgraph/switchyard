#!/usr/bin/env bash
# Runs as root on an Ubuntu VM. Installs the Rex package at a pinned version and holds it there,
# so apt upgrades don't move it.
# Usage: install-rex.sh CHANNEL VERSION
#   VERSION is as `rex version` prints it, such as 1.0.1-preview.1
set -euo pipefail
channel=$1
# Debian versions sort a pre-release below its release with ~ instead of -.
package=${2/-/\~}
export DEBIAN_FRONTEND=noninteractive

[[ $(dpkg-query -W -f '${Status} ${Version}' rex 2>/dev/null) == "install ok installed $package" ]] &&
  exit 0
apt-get update -qq
# The install script adds the Rex package repository for the channel, and makes apt prefer it
# to Ubuntu's unrelated rex package. It installs the channel's newest version, which the pinned
# one then replaces.
if ! apt-cache madison rex | grep -qF "| $package |"; then
  curl -fsSL https://pkgs.superlogical.com/rex/install.sh -o /tmp/rex-install.sh
  sh /tmp/rex-install.sh --channel "$channel"
  rm -f /tmp/rex-install.sh
fi
apt-mark unhold rex >/dev/null 2>&1 || true
apt-get install -y -qq --allow-downgrades "rex=$package"
apt-mark hold rex >/dev/null
