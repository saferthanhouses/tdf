#!/usr/bin/env bash
# pass/fail always succeed, so `cond && pass || fail` is safe here.
# shellcheck disable=SC2015
# Tests secrets.sh and tofu.sh against a throwaway secrets file. age only reads passphrases from a
# terminal, so expect types them.
#   infra/terraform/tests/secrets.test.sh
set -euo pipefail

HERE=$(cd "$(dirname "$0")/.." && pwd)
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export INFRA_SECRETS_FILE=$TMP/secrets.env.age
PASS=correct-horse-battery

failures=0
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }

# A fake editor: replaces the file with $EDIT_CONTENT.
cat >"$TMP/editor" <<'EOF'
#!/bin/sh
printf '%s\n' "$EDIT_CONTENT" >"$1"
EOF
chmod +x "$TMP/editor"
export EDITOR=$TMP/editor

# Runs a command, answering every age passphrase prompt with $1, and exits with its status.
cat >"$TMP/answer.exp" <<'EOF'
set passphrase [lindex $argv 0]
log_user 1
set timeout 20
spawn -noecho {*}[lrange $argv 1 end]
while 1 {
	expect {
		-re {passphrase[^:]*:} { send -- "$passphrase\r"; exp_continue }
		timeout { puts "timed out"; exit 99 }
		eof { break }
	}
}
catch wait result
exit [lindex $result 3]
EOF
with_passphrase() {
	expect "$TMP/answer.exp" "$@" 2>&1 | tr -d '\r'
	return "${PIPESTATUS[0]}"
}

echo "== init"
EDIT_CONTENT=$'# a comment\nTF_VAR_state_passphrase=state-pass-123\nDIGITALOCEAN_TOKEN="dop_v1_quoted"\nSPACES_ACCESS_KEY_ID=SPACESKEY\nSPACES_SECRET_ACCESS_KEY=spaces/secret+with=chars\nGITHUB_TOKEN=github_pat_123' \
	with_passphrase "$PASS" "$HERE/secrets.sh" init >/dev/null
[[ -f $INFRA_SECRETS_FILE ]] && pass "creates the encrypted file" || fail "no file"
[[ $(head -c 21 "$INFRA_SECRETS_FILE") == "age-encryption.org/v1" ]] && ! grep -q "dop_v1" "$INFRA_SECRETS_FILE" &&
	pass "it's age-encrypted, no secret in plain text" || fail "file isn't encrypted"
[[ $(stat -f %Lp "$INFRA_SECRETS_FILE" 2>/dev/null || stat -c %a "$INFRA_SECRETS_FILE") == 600 ]] && pass "readable by you only" || fail "permissions"
out=$(with_passphrase "$PASS" "$HERE/secrets.sh" init || true)
[[ $out == *"already exists"* ]] && pass "init won't overwrite an existing file" || fail "init overwrote: $out"

echo "== run"
out=$(with_passphrase "$PASS" "$HERE/secrets.sh" run -- env)
[[ $out == *$'\nDIGITALOCEAN_TOKEN=dop_v1_quoted'* && $out == *$'\nSPACES_SECRET_ACCESS_KEY=spaces/secret+with=chars'* ]] &&
	pass "the command gets every secret, quotes stripped, '=' in values kept" || fail "env: $out"
[[ $out != *"a comment"* ]] && pass "comments are skipped" || fail "comment leaked into env"
[[ $out != *"warning"* ]] && pass "no warning when everything is set" || fail "unexpected warning"
[[ -z ${DIGITALOCEAN_TOKEN:-} ]] && pass "nothing is left in the calling shell" || fail "leaked into this shell"
out=$(with_passphrase "wrong-passphrase" "$HERE/secrets.sh" run -- echo SHOULD_NOT_RUN || true)
[[ $out == *"couldn't decrypt"* && $out != *"SHOULD_NOT_RUN"* ]] && pass "a wrong passphrase fails and runs nothing" || fail "wrong passphrase: $out"

echo "== edit"
EDIT_CONTENT=$'TF_VAR_state_passphrase=state-pass-123\nDIGITALOCEAN_TOKEN=dop_v1_rotated\nGITHUB_TOKEN=github_pat_123' \
	with_passphrase "$PASS" "$HERE/secrets.sh" edit >/dev/null
out=$(with_passphrase "$PASS" "$HERE/secrets.sh" run -- env)
[[ $out == *"DIGITALOCEAN_TOKEN=dop_v1_rotated"* ]] && pass "edit saves the change" || fail "edit didn't save"
[[ $out == *"warning: empty in"*"SPACES_ACCESS_KEY_ID SPACES_SECRET_ACCESS_KEY"* ]] && pass "warns which secrets are missing" || fail "no missing warning: $out"
[[ -z $(find "$TMP" -name secrets.env -o -name '*.new') ]] && pass "no plaintext copy left behind" || fail "plaintext left"

echo "== a malformed line"
EDIT_CONTENT=$'DIGITALOCEAN_TOKEN=dop_v1_ok\nthis line holds a secret-value-xyz' with_passphrase "$PASS" "$HERE/secrets.sh" edit >/dev/null
out=$(with_passphrase "$PASS" "$HERE/secrets.sh" run -- echo SHOULD_NOT_RUN || true)
[[ $out == *"isn't KEY=value"* && $out != *"secret-value-xyz"* && $out != *"SHOULD_NOT_RUN"* ]] &&
	pass "fails without printing the line" || fail "malformed line: $out"

echo "== tofu.sh"
EDIT_CONTENT='TF_VAR_state_passphrase=state-pass-123' with_passphrase "$PASS" "$HERE/secrets.sh" edit >/dev/null
mkdir -p "$TMP/bin"
# shellcheck disable=SC2016 # expanded when the fake tofu runs
printf '#!/bin/sh\necho "tofu args: $*"\necho "passphrase: $TF_VAR_state_passphrase"\n' >"$TMP/bin/tofu"
chmod +x "$TMP/bin/tofu"
out=$(cd / && PATH="$TMP/bin:$PATH" with_passphrase "$PASS" "$HERE/tofu.sh" plan -out=x)
[[ $out == *"tofu args: -chdir=$HERE plan -out=x"* && $out == *"passphrase: state-pass-123"* ]] &&
	pass "runs tofu in infra/terraform from anywhere, with the secrets" || fail "tofu.sh: $out"

echo
if ((failures)); then echo "$failures check(s) failed"; exit 1; fi
echo "All checks passed"
