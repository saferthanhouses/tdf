#!/usr/bin/env bash
# The secrets OpenTofu reads from the environment (provider credentials and the state passphrase),
# kept in one passphrase-encrypted file, secrets.env.age (gitignored), with age
# (https://age-encryption.org; brew install age). age asks for the passphrase on the terminal.
#
#   ./secrets.sh init               create the file: opens your editor on a template, then encrypts it
#   ./secrets.sh edit               decrypt into your editor, re-encrypt when you close it
#   ./secrets.sh run -- <command>   run one command with the secrets in its environment
#   ./tofu.sh <args>                the same for tofu: ./tofu.sh plan, ./tofu.sh apply
#
# The decrypted values only ever reach the one command's environment (and, during edit, a private
# temporary file that is deleted afterwards): not your shell, its history, or the repo.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
FILE=${INFRA_SECRETS_FILE:-$HERE/secrets.env.age}
REQUIRED=(TF_VAR_state_passphrase DIGITALOCEAN_TOKEN SPACES_ACCESS_KEY_ID SPACES_SECRET_ACCESS_KEY GITHUB_TOKEN)

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
command -v age >/dev/null || die "age isn't installed: brew install age"

template() {
	cat <<'EOF'
# Secrets for infra/terraform, encrypted with age. KEY=value, one per line; lines starting # are comments.
# What each one is and where to make it: infra/platform/README.md, "Setting up".
TF_VAR_state_passphrase=
DIGITALOCEAN_TOKEN=
SPACES_ACCESS_KEY_ID=
SPACES_SECRET_ACCESS_KEY=
GITHUB_TOKEN=
EOF
}

# Opens $1 (plaintext, in a private temp dir) in the editor, then encrypts it over $FILE.
edit_and_encrypt() {
	"${EDITOR:-vi}" "$1"
	echo "Choose the passphrase (age asks twice). Keep it in your password manager."
	age --passphrase --output "$FILE.new" "$1"
	mv "$FILE.new" "$FILE"
	chmod 600 "$FILE"
	echo "Saved $FILE"
}

with_private_tmp() {
	local tmp
	tmp=$(mktemp -d)
	chmod 700 "$tmp"
	# shellcheck disable=SC2064 # expand now: $tmp is local
	trap "rm -rf '$tmp'" EXIT
	"$@" "$tmp"
}

init() {
	[[ ! -e $FILE ]] || die "$FILE already exists: use ./secrets.sh edit"
	template >"$1/secrets.env"
	edit_and_encrypt "$1/secrets.env"
}

edit() {
	[[ -f $FILE ]] || die "no $FILE yet: run ./secrets.sh init"
	age --decrypt --output "$1/secrets.env" "$FILE" || die "couldn't decrypt $FILE (wrong passphrase?)"
	edit_and_encrypt "$1/secrets.env"
}

run() {
	[[ ${1:-} == -- ]] && shift
	(($#)) || die "usage: ./secrets.sh run -- <command> [args]"
	[[ -f $FILE ]] || die "no $FILE yet: run ./secrets.sh init"
	local plain line key value
	plain=$(age --decrypt "$FILE") || die "couldn't decrypt $FILE (wrong passphrase?)"
	while IFS= read -r line; do
		[[ $line =~ ^[[:space:]]*(#|$) ]] && continue
		# Never echo the line: it holds a secret.
		[[ $line =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || die "a line in $FILE isn't KEY=value: fix it with ./secrets.sh edit"
		key=${BASH_REMATCH[1]} value=${BASH_REMATCH[2]}
		if [[ $value =~ ^\"(.*)\"$ || $value =~ ^\'(.*)\'$ ]]; then value=${BASH_REMATCH[1]}; fi
		export "$key=$value"
	done <<<"$plain"
	unset plain line value

	local missing=() k
	for k in "${REQUIRED[@]}"; do [[ -n ${!k:-} ]] || missing+=("$k"); done
	((${#missing[@]} == 0)) || printf 'warning: empty in %s: %s\n' "$FILE" "${missing[*]}" >&2
	exec "$@"
}

case ${1:-} in
init | edit) with_private_tmp "$1" ;;
run) shift && run "$@" ;;
*) die "usage: ./secrets.sh init | edit | run -- <command>" ;;
esac
