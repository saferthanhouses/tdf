#!/usr/bin/env bash
# tofu, with its credentials and state passphrase from secrets.env.age (see secrets.sh). Run from
# anywhere: ./tofu.sh plan, ./tofu.sh apply, ./tofu.sh output -raw droplet_ip
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
exec "$HERE/secrets.sh" run -- tofu -chdir="$HERE" "$@"
