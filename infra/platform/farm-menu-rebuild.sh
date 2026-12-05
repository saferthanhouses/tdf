#!/usr/bin/env bash
# Rebuilds the farm site with the latest online menu from Square. Daily from cron (provision.sh), or
# by hand after changing items in the Square Dashboard:
#
#   sudo /opt/platform/repo/infra/platform/farm-menu-rebuild.sh
#
#   1. farm-menu-pull writes $STATE_DIR/farm-menu/menu.json. It replaces the file only when the pull
#      succeeds, so that directory always holds the last good menu.
#   2. The farm-site image is built with that menu, then the container is swapped. If the build fails,
#      the running site isn't touched. (Code deploys build from the same last good menu.)
#
# Writes one line per run to $FARM_MENU_LOG (default /var/log/farm-menu.log, rotated by provision.sh).
# Exits non-zero on failure, with the details on stderr.
set -euo pipefail

ENV_FILE=${PLATFORM_ENV:-/opt/platform/.env}
# shellcheck source=platform.env.example
source "$ENV_FILE"
STATE_DIR=${STATE_DIR:-/opt/platform/state}
MENU_DIR=$STATE_DIR/farm-menu
LOG=${FARM_MENU_LOG:-/var/log/farm-menu.log}

record() {
	printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >>"$LOG"
	printf '%s\n' "$*"
}

# One rebuild at a time. flock is on the Droplet (util-linux); macOS, where the e2e test runs, has none.
exec 9>"$STATE_DIR/farm-menu-rebuild.lock"
if command -v flock >/dev/null && ! flock -n 9; then
	record "skipped: another rebuild is running"
	exit 0
fi

install -d -m 755 "$MENU_DIR"

if ! out=$(platform-compose --profile tools run --rm -T farm-menu-pull 2>&1); then
	printf '%s\n' "$out" >&2
	# The line after "Menu pull failed" is the reason (a Square error, missing settings); else the last line.
	reason=$(sed -n '/^Menu pull failed/{n;p;q;}' <<<"$out")
	record "FAILED: menu pull (${reason:-$(tail -n 1 <<<"$out")}). Site unchanged."
	exit 1
fi
items=$(sed -n 's/^Menu pulled: \([0-9]*\) items.*/\1/p' <<<"$out" | tail -n 1)

if ! out=$(platform-compose build -q farm-site 2>&1); then
	printf '%s\n' "$out" >&2
	record "FAILED: farm-site build with ${items:-?} items. Site unchanged."
	exit 1
fi
if ! out=$(platform-compose up -d --no-deps --wait farm-site 2>&1); then
	printf '%s\n' "$out" >&2
	record "FAILED: farm-site restart with ${items:-?} items."
	exit 1
fi
record "ok: ${items:-?} items"
