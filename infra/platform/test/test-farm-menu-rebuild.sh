#!/usr/bin/env bash
# pass/fail always succeed, so `cond && pass || fail` is safe here.
# shellcheck disable=SC2015
# Tests farm-menu-rebuild.sh's control flow with a stub platform-compose: what it runs, what it logs,
# and that a failure stops before the site is touched. No Docker needed; the e2e test covers the
# real images.
#   infra/platform/test/test-farm-menu-rebuild.sh
set -euo pipefail

SCRIPT=$(cd "$(dirname "$0")/.." && pwd)/farm-menu-rebuild.sh
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
failures=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }

mkdir -p "$TMP/bin" "$TMP/state"
printf 'STATE_DIR=%s\n' "$TMP/state" >"$TMP/.env"
# The stub records each call, and fails the step named in $STUB_FAIL (pull, build or up).
cat >"$TMP/bin/platform-compose" <<'EOF'
#!/usr/bin/env bash
echo "$*" >>"$STUB_CALLS"
case "$*" in
*"run --rm -T farm-menu-pull"*)
	if [[ ${STUB_FAIL:-} == pull ]]; then
		echo "Menu pull failed; /menu/menu.json was not changed."
		echo "GET /v2/catalog/list?types=ITEM%2CIMAGE: HTTP 401 (UNAUTHORIZED: This request could not be authorized.)"
		exit 1
	fi
	if [[ ${STUB_FAIL:-} == settings ]]; then
		echo "Menu pull failed; /menu/menu.json was not changed."
		echo "Missing or invalid Square settings:"
		echo "  SQUARE_ACCESS_TOKEN: Too small"
		echo "  SQUARE_ATTR_MAXQTY_ID: Too small"
		exit 1
	fi
	echo "Menu pulled: 7 items, 9 variations -> /menu/menu.json" ;;
"build -q farm-site") [[ ${STUB_FAIL:-} != build ]] || { echo "build exploded"; exit 1; } ;;
"up -d --no-deps --wait farm-site") [[ ${STUB_FAIL:-} != up ]] || exit 1 ;;
esac
EOF
chmod +x "$TMP/bin/platform-compose"

run() {
	: >"$TMP/calls"
	rm -f "$TMP/log"
	env PATH="$TMP/bin:$PATH" PLATFORM_ENV="$TMP/.env" FARM_MENU_LOG="$TMP/log" STUB_CALLS="$TMP/calls" \
		STUB_FAIL="${1:-}" "$SCRIPT" >"$TMP/out" 2>"$TMP/err"
}
calls() { cat "$TMP/calls"; }
log_line() { cat "$TMP/log"; }

echo "== success"
run && pass "exits 0" || fail "exited non-zero: $(cat "$TMP/err")"
[[ $(calls) == $'--profile tools run --rm -T farm-menu-pull\nbuild -q farm-site\nup -d --no-deps --wait farm-site' ]] &&
	pass "pulls, then builds, then swaps farm-site" || fail "unexpected calls: $(calls)"
[[ $(log_line) =~ ^20[0-9-]+T[0-9:]+Z\ ok:\ 7\ items$ ]] && pass "logs one timestamped line with the item count" ||
	fail "log: $(log_line)"
[[ -d $TMP/state/farm-menu ]] && pass "creates the menu directory" || fail "no $TMP/state/farm-menu"

echo "== pull fails (e.g. revoked token)"
if run pull; then fail "exited 0"; else pass "exits non-zero"; fi
[[ $(calls) == "--profile tools run --rm -T farm-menu-pull" ]] && pass "doesn't build or touch the site" ||
	fail "went on to: $(calls)"
[[ $(log_line) == *"FAILED: menu pull (GET /v2/catalog/list"*"HTTP 401"*"). Site unchanged." ]] &&
	pass "logs the Square error" || fail "log: $(log_line)"
grep -q "Menu pull failed" "$TMP/err" && pass "full output on stderr" || fail "stderr: $(cat "$TMP/err")"

echo "== Square not configured"
if run settings; then fail "exited 0"; else pass "exits non-zero"; fi
[[ $(log_line) == *"FAILED: menu pull (Missing or invalid Square settings:). Site unchanged." ]] &&
	pass "logs the reason, not just the last missing setting" || fail "log: $(log_line)"

echo "== build fails"
if run build; then fail "exited 0"; else pass "exits non-zero"; fi
[[ $(calls) != *"up -d"* ]] && pass "doesn't swap the container" || fail "swapped anyway: $(calls)"
[[ $(log_line) == *"FAILED: farm-site build with 7 items. Site unchanged." ]] && pass "logs the failure" ||
	fail "log: $(log_line)"

echo "== swap fails"
if run up; then fail "exited 0"; else pass "exits non-zero"; fi
[[ $(log_line) == *"FAILED: farm-site restart with 7 items." ]] && pass "logs the failure" || fail "log: $(log_line)"

if command -v flock >/dev/null; then
	echo "== already running"
	exec 8>"$TMP/state/farm-menu-rebuild.lock"
	flock 8
	run && pass "exits 0" || fail "exited non-zero"
	[[ ! -s $TMP/calls ]] && pass "does nothing" || fail "ran: $(calls)"
	[[ $(log_line) == *"skipped: another rebuild is running" ]] && pass "logs that it skipped" || fail "log: $(log_line)"
	exec 8>&-
else
	echo "== already running: skipped (no flock here; it's on the Droplet)"
fi

echo
if ((failures)); then echo "$failures check(s) failed"; exit 1; fi
echo "All checks passed"
