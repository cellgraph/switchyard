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

# The status starts with "hold" once a previous run has held the package.
if [[ $(dpkg-query -W -f '${Status} ${Version}' rex 2>/dev/null) == *" ok installed $package" ]]; then
  apt-mark hold rex >/dev/null
  exit 0
fi
apt-get update -qq
# The install script adds the Rex package repository for the channel, and makes apt prefer it
# to Ubuntu's unrelated rex package. It installs the channel's newest version, which the pinned
# one then replaces.
if ! apt-cache madison rex | grep -F "| $package |" >/dev/null; then
  curl -fsSL https://pkgs.superlogical.com/rex/install.sh -o /tmp/rex-install.sh
  sh /tmp/rex-install.sh --channel "$channel"
  rm -f /tmp/rex-install.sh
fi
apt-get install -y -qq --allow-downgrades --allow-change-held-packages "rex=$package"
apt-mark hold rex >/dev/null
