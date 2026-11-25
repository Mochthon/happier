#!/bin/sh
set -eu
umask 077
XAUTHORITY=$(mktemp)
export XAUTHORITY
xauth nmerge -
test -s "$XAUTHORITY"
exec dbus-run-session -- /usr/local/bin/happier-desktop "$@"
