#!/usr/bin/env bash
# pass/fail always succeed, so `cond && pass || fail` is safe here.
# shellcheck disable=SC2015
# End-to-end test of the platform stack on this machine, with an S3 gateway (Versity) standing in for
# DO Spaces.
#   infra/platform/test/e2e.sh
#
# Runs as compose project "platform-e2e" with its own volumes; it doesn't touch the dev database.
# Covers: the Postgres image, WAL archiving and pgBackRest backups to S3, create-app-db.sh, migrations,
# the API and web containers, check-backup-freshness.sh, and restore-test.sh (refusing an unreviewed
# database, then restoring, sanitizing and uploading dumps). Not covered: Tailscale, Caddy's public
# certificates, the DigitalOcean Droplet lifecycle, real Spaces.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
PROJECT=platform-e2e
NETWORK=${PROJECT}_backend
WEB_PORT=${E2E_WEB_PORT:-18081}
FARM_API_PORT=${E2E_FARM_API_PORT:-18082}
FARM_ADMIN_PORT=${E2E_FARM_ADMIN_PORT:-18084}
FARM_SITE_PORT=${E2E_FARM_SITE_PORT:-18085}
TMP=$(mktemp -d)
S3_USER=e2es3admin
S3_PASS=e2es3password12345

failures=0
step() { printf '\n== %s\n' "$*"; }
# Runs a command silently, printing its output only if it fails.
quiet() {
	local out
	if ! out=$("$@" 2>&1); then
		printf '%s\n' "$out" >&2
		return 1
	fi
}
pass() { printf '  ok    %s\n' "$1"; }
fail() { printf '  FAIL  %s\n' "$1"; failures=$((failures + 1)); }

# --- Scaffolding ------------------------------------------------------------------------------
mkdir -p "$TMP/bin" "$TMP/state/postgres" "$TMP/state/pgbackrest" "$TMP/s3-certs"
cat >"$TMP/.env" <<EOF
POSTGRES_SUPERUSER_PASSWORD=e2esuperuserpassword
APP_DATABASES="barnbooks farm umami"
BARNBOOKS_OWNER_PASSWORD=e2eownerpassword123
BARNBOOKS_APP_PASSWORD=e2eapppassword12345
BARNBOOKS_READONLY_PASSWORD=e2ereadonlypassword
FARM_OWNER_PASSWORD=e2efarmownerpassword
FARM_APP_PASSWORD=e2efarmapppassword12
FARM_READONLY_PASSWORD=e2efarmreadonlypassword
UMAMI_OWNER_PASSWORD=e2eumamiownerpassword
UMAMI_APP_PASSWORD=e2eumamiapppassword1
UMAMI_READONLY_PASSWORD=e2eumamireadonlypassword
UMAMI_APP_SECRET=e2eumamiappsecret
FARM_SITE_DOMAIN=localhost
ACME_EMAIL=e2e@example.com
STATE_DIR=$TMP/state
PGDATA_DIR=pgdata
DB_MEM_LIMIT=512m
HC_BACKUP_URL=
EOF
printf 'shared_buffers = 128MB\n' >"$TMP/state/postgres/tuning.conf"
cat >"$TMP/state/pgbackrest/pgbackrest.conf" <<EOF
[global]
repo1-type=s3
repo1-s3-endpoint=s3
repo1-storage-port=9000
repo1-s3-uri-style=path
repo1-storage-verify-tls=n
repo1-s3-region=us-east-1
repo1-s3-bucket=backups
repo1-s3-key=$S3_USER
repo1-s3-key-secret=$S3_PASS
repo1-path=/platform
repo1-retention-full=4
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=e2e-cipher-pass
compress-type=zst
start-fast=y

[main]
pg1-path=/var/lib/postgresql/18/docker
EOF
chmod 644 "$TMP/state/pgbackrest/pgbackrest.conf"

# pgBackRest only talks to S3 over TLS, so the gateway gets a throwaway self-signed certificate.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=s3 -addext subjectAltName=DNS:s3 \
	-keyout "$TMP/s3-certs/private.key" -out "$TMP/s3-certs/public.crt" 2>/dev/null
chmod 644 "$TMP/s3-certs/private.key"

cat >"$TMP/override.yaml" <<EOF
services:
  s3:
    image: versity/versitygw:latest
    command: ["--access", "$S3_USER", "--secret", "$S3_PASS", "--port", ":9000",
              "--cert", "/certs/public.crt", "--key", "/certs/private.key", "posix", "/data"]
    volumes:
      - $TMP/s3-certs:/certs:ro
      - s3-data:/data
    networks: [backend]
  barnbooks-web:
    ports: ["127.0.0.1:$WEB_PORT:80"]
  farm-api:
    ports: ["127.0.0.1:$FARM_API_PORT:3002"]
  farm-admin:
    ports: ["127.0.0.1:$FARM_ADMIN_PORT:3003"] # in production only the ts-farm sidecar reaches it
  farm-site:
    ports: ["127.0.0.1:$FARM_SITE_PORT:4321"]
volumes:
  s3-data: {}
EOF
cat >"$TMP/bin/platform-compose" <<EOF
#!/bin/sh
exec docker compose -p $PROJECT --project-directory "$ROOT/infra/platform" -f "$ROOT/infra/platform/compose.yaml" -f "$TMP/override.yaml" --env-file "$TMP/.env" "\$@"
EOF
chmod +x "$TMP/bin/platform-compose"
export PATH="$TMP/bin:$PATH" PLATFORM_ENV=$TMP/.env

cleanup() {
	platform-compose --profile tools down -v --remove-orphans >/dev/null 2>&1 || true
	docker rm -f platform-e2e-restore-db >/dev/null 2>&1 || true
	docker volume rm -f platform-e2e-restore-pgdata >/dev/null 2>&1 || true
	rm -rf "$TMP"
}
trap cleanup EXIT

aws_s3() {
	docker run --rm --network "$NETWORK" -e AWS_ACCESS_KEY_ID=$S3_USER -e AWS_SECRET_ACCESS_KEY=$S3_PASS \
		-e AWS_DEFAULT_REGION=us-east-1 -v "$TMP:/work" amazon/aws-cli --endpoint-url https://s3:9000 --no-verify-ssl "$@" 2>/dev/null
}
pgbackrest() { platform-compose exec -T -u postgres db pgbackrest --stanza=main "$@"; }
psql_super() { platform-compose exec -T -u postgres db psql -v ON_ERROR_STOP=1 -qAt "$@"; }

# --- Stack ------------------------------------------------------------------------------------
step "Building images"
platform-compose build -q db barnbooks-api barnbooks-web farm-api farm-site

step "S3 gateway (Spaces stand-in)"
quiet platform-compose up -d s3
for _ in $(seq 1 30); do aws_s3 s3 ls >/dev/null && break; sleep 1; done
quiet aws_s3 s3 mb s3://backups && quiet aws_s3 s3 mb s3://dumps && pass "buckets created"

step "Postgres, app database, backups"
quiet platform-compose up -d --wait db && pass "db healthy"
quiet "$ROOT/infra/platform/create-app-db.sh" barnbooks && pass "create-app-db.sh barnbooks"
quiet "$ROOT/infra/platform/create-app-db.sh" farm && pass "create-app-db.sh farm"
quiet "$ROOT/infra/platform/create-app-db.sh" umami && pass "create-app-db.sh umami"
quiet pgbackrest stanza-create && quiet pgbackrest check && pass "stanza created; WAL archiving to S3 works"
quiet pgbackrest --type=full backup && pass "full backup"

step "barnbooks app"
quiet platform-compose --profile tools run --rm barnbooks-migrate && pass "migrations as barnbooks_owner"
quiet platform-compose up -d --wait barnbooks-api barnbooks-web
code=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$WEB_PORT/")
[[ $code == 200 ]] && pass "web app served" || fail "web app returned $code"
lookups=$(curl -s "http://127.0.0.1:$WEB_PORT/api/lookups")
cash_id=$(jq -r '.accounts[] | select(.name == "Cash") | .id' <<<"$lookups" 2>/dev/null || true)
[[ -n $cash_id ]] && pass "API reachable through the web proxy" || fail "API lookups failed: ${lookups:0:200}"

# Personal data that sanitizing must remove.
curl -sf -X POST "http://127.0.0.1:$WEB_PORT/api/vendors" -H 'content-type: application/json' \
	-d '{"name":"Dave Testperson","match_patterns":["DAVE TESTPERSON"]}' >/dev/null
curl -sf -X POST "http://127.0.0.1:$WEB_PORT/api/transactions" -H 'content-type: application/json' \
	-d "{\"date\":\"2026-10-18\",\"account_id\":$cash_id,\"amount\":-42.5,\"description\":\"Paid Dave Testperson cash\"}" >/dev/null &&
	pass "wrote a vendor and transaction through the API"

step "farm api"
quiet platform-compose --profile tools run --rm farm-migrate && pass "migrations as farm_owner"
quiet platform-compose up -d --wait farm-api
# Personal data that sanitizing must remove.
signup=$(curl -s -X POST "http://127.0.0.1:$FARM_API_PORT/api/subscribe" -H 'accept: application/json' \
	-d 'email=Dave.Testperson@example.org&source=/')
[[ $(jq -r .ok <<<"$signup" 2>/dev/null) == true ]] && pass "signed up through the API" || fail "signup failed: ${signup:0:200}"
[[ $(psql_super -d farm -c "SELECT email FROM subscriber") == dave.testperson@example.org ]] &&
	pass "stored as farm_app, email normalized" || fail "signup not stored"
# Unsubscribing keeps the row (with unsubscribed_at set), so the sanitize check below still sees the email.
token=$(psql_super -d farm -c "SELECT unsubscribe_token FROM subscriber")
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$FARM_API_PORT/api/unsubscribe?token=$token" \
	-d 'List-Unsubscribe=One-Click')
[[ $code == 200 && $(psql_super -d farm -c "SELECT count(*) FROM subscriber WHERE unsubscribed_at IS NOT NULL") == 1 ]] &&
	pass "one-click unsubscribe as farm_app" || fail "unsubscribe returned $code"

step "farm site (Node server) and ordering switched off"
quiet platform-compose up -d farm-site
SITE="http://127.0.0.1:$FARM_SITE_PORT"
for _ in $(seq 1 30); do curl -sf -o /dev/null "$SITE/" && break; sleep 1; done
[[ $(curl -s "$SITE/") == *"Get farm updates"* ]] && pass "serves the prebuilt homepage" || fail "homepage not served"
order_page=$(curl -s "$SITE/order")
[[ $order_page == *"next ordering window opens soon"* && $order_page != *"data-order"* ]] &&
	pass "/order, rendered from farm-api inside the platform: ordering off, so 'opens soon'" || fail "/order: ${order_page:0:300}"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "http://127.0.0.1:$FARM_API_PORT/api/orders" -H 'content-type: application/json' -d '{}')
[[ $code == 503 ]] && pass "farm-api refuses orders while ordering is off" || fail "order with ordering off returned $code"

step "Tailscale sidecars (config only: running them needs real auth keys)"
config=$(platform-compose --profile tailscale config --format json)
for svc in $(jq -r '.services | keys[] | select(startswith("ts-"))' <<<"$config"); do
	host=$(jq -r --arg s "$svc" '.services[$s].hostname // empty' <<<"$config")
	serve=$(jq -r --arg s "$svc" '.services[$s].volumes[] | select(.target == "/config/serve.json") | .source' <<<"$config")
	for target in $(jq -r '.. | .Proxy? // empty' "$serve" | sed -E 's#^https?://([^:/]+).*#\1#'); do
		# A container's own hostname resolves to itself, so the proxy would connect back to the sidecar.
		[[ $target != "$host" ]] && pass "$svc proxies to $target, not its own hostname ($host)" ||
			fail "$svc's serve config proxies to $target, its own hostname: it would connect to itself (a 502)"
	done
done

step "farm admin"
quiet platform-compose up -d farm-admin
networks=$(docker inspect -f '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$(platform-compose ps -q farm-admin)")
[[ $networks == *"${PROJECT}_farm-admin"* && $networks == *"${PROJECT}_backend"* && $networks != *"${PROJECT}_public"* ]] &&
	pass "farm-admin is on backend and farm-admin, not public: Caddy can't reach it" || fail "farm-admin networks: $networks"
ADMIN="http://127.0.0.1:$FARM_ADMIN_PORT"
for _ in $(seq 1 30); do curl -sf -o /dev/null "$ADMIN/runs" && break; sleep 1; done
admin_post() { curl -s -o /dev/null -w '%{redirect_url}' -X POST "$ADMIN$1" -H "origin: $ADMIN" --data "$2"; }
run_url=$(admin_post /runs 'name=E2E+run&order_deadline=2099-01-10T20:00&deposit=25')
[[ $run_url == *"/runs/"*"notice="* ]] && pass "creates a draft run through the admin form" || fail "create run redirected to: $run_url"
run_path=$(sed -E 's#^https?://[^/]+##; s#\?.*##' <<<"$run_url")
[[ $(admin_post "$run_path/stops" 'name=Bushwick&address=Maria+Hernandez+Park&pickup_start=2099-01-12T10:00&pickup_end=2099-01-12T12:00') == *"notice=Stop"* ]] &&
	pass "adds a stop" || fail "add stop failed"
# The pages render in the container (JSX compiled for Hono, whatever the working directory)
runs_page=$(curl -s -w '\n%{http_code}' "$ADMIN/runs")
[[ $runs_page == *"<h1>Delivery runs</h1>"*"E2E run"* && $runs_page == *$'\n200' ]] && pass "renders the runs page" ||
	fail "runs page: ${runs_page: -300}"
run_page=$(curl -s -w '\n%{http_code}' "$ADMIN$run_path")
[[ $run_page == *"Bushwick"*"Maria Hernandez Park"* && $run_page == *$'\n200' ]] && pass "renders the run page with its stop" ||
	fail "run page: ${run_page: -300}"
code=$(curl -s -o /dev/null -w '%{http_code}' -X POST "$ADMIN/runs" -H 'origin: https://evil.example' --data 'name=x')
[[ $code == 403 ]] && pass "refuses a form posted from another site" || fail "cross-site post returned $code"
[[ $(curl -s "$ADMIN$run_path/menu" -o /dev/null -w '%{redirect_url}') == *"Square+isn"* ]] &&
	pass "without Square settings, Open ordering says what's missing" || fail "menu preview without Square didn't explain"
# Personal data on an order, for the sanitize check below.
psql_super -d farm -c "INSERT INTO orders (short_code, run_id, stop_id, name, email, phone, est_total_cents, deposit_cents, square_payment_id)
	SELECT 'E2ETST', r.id, s.id, 'Dave Testperson', 'dave.testperson@example.org', '917-555-0123', 4000, 2500, 'pay_testperson'
	FROM delivery_runs r JOIN stops s ON s.run_id = r.id LIMIT 1" && pass "an order with a customer's details"

# Stand-ins for Umami's tables (its image isn't run here): a visit, and its migration history.
psql_super -d umami -c "CREATE TABLE website_event (url_path text); INSERT INTO website_event VALUES ('/order?from=testperson');
	CREATE TABLE _prisma_migrations (migration_name text); INSERT INTO _prisma_migrations VALUES ('01_init')" &&
	pass "umami database with a visit"

# A third database with no sanitize script.
psql_super -c "CREATE DATABASE scratch" && psql_super -d scratch -c "CREATE TABLE t (i int); INSERT INTO t VALUES (1)"
quiet pgbackrest --type=diff backup && quiet pgbackrest check && pass "diff backup; latest WAL archived"

step "check-backup-freshness.sh"
if out=$("$ROOT/infra/postgres/check-backup-freshness.sh" 2>&1) && [[ $out == *"OK: latest diff backup"* ]]; then
	pass "reports OK against the real repository"
else
	fail "freshness check: $out"
fi

# --- Restore test -----------------------------------------------------------------------------
restore_env() {
	env RESTORE_ENV=/dev/null RESTORE_NAME=platform-e2e-restore RUN_TAG=e2e DOCKER_NETWORK="$NETWORK" RECOVERY_TIMEOUT=180 \
		SPACES_ENDPOINT=s3 SPACES_BUCKET=backups SPACES_REPO_PATH=/platform \
		SPACES_KEY=$S3_USER SPACES_SECRET=$S3_PASS PGBACKREST_CIPHER_PASS=e2e-cipher-pass \
		PGBACKREST_EXTRA=$'repo1-storage-port=9000\nrepo1-s3-uri-style=path\nrepo1-storage-verify-tls=n' \
		DUMPS_ENDPOINT_URL=https://s3:9000 DUMPS_EXTRA_ARGS=--no-verify-ssl DUMPS_BUCKET=dumps \
		DUMPS_KEY=$S3_USER DUMPS_SECRET=$S3_PASS "$@"
}

step "restore-test.sh refuses a database with no sanitize script"
if out=$(restore_env "$ROOT/infra/postgres/restore-test.sh" 2>&1); then
	fail "restore test passed despite unreviewed database 'scratch'"
elif [[ $out == *"no sanitize/<db>.sql for: scratch"* ]]; then
	pass "failed naming 'scratch'"
else
	fail "unexpected failure: ${out: -400}"
fi
[[ -z $(aws_s3 s3 ls --recursive s3://dumps/) ]] && pass "nothing uploaded" || fail "dumps were uploaded by a failed run"

step "restore-test.sh with scratch marked as having no personal data"
if out=$(restore_env NO_PII_DATABASES=scratch "$ROOT/infra/postgres/restore-test.sh" 2>&1); then
	pass "restore, sanitize and upload succeeded"
else
	fail "restore test failed: ${out: -600}"
fi
listing=$(aws_s3 s3 ls --recursive s3://dumps/restore-test/ || true)
for f in barnbooks.dump farm.dump umami.dump scratch.dump _SUCCESS; do
	grep -q -- "-e2e/$f\$" <<<"$listing" && pass "uploaded $f" || fail "missing $f in dumps bucket"
done

key=$(awk '/-e2e\/barnbooks.dump$/ { print $4 }' <<<"$listing")
if [[ -n $key ]] && quiet aws_s3 s3 cp "s3://dumps/$key" /work/barnbooks.dump; then
	sql=$(docker run --rm -v "$TMP:/work:ro" platform/postgres:18 pg_restore -f - /work/barnbooks.dump)
	if grep -q 'Testperson' <<<"$sql"; then fail "sanitized dump still contains 'Testperson'"
	else pass "sanitized dump has no trace of the personal data"; fi
	grep -q $'\t-42.50\t' <<<"$sql" && pass "amounts kept in the dump" || fail "amount -42.50 missing from the dump"
else
	fail "could not download barnbooks.dump"
fi

key=$(awk '/-e2e\/farm.dump$/ { print $4 }' <<<"$listing")
if [[ -n $key ]] && quiet aws_s3 s3 cp "s3://dumps/$key" /work/farm.dump; then
	sql=$(docker run --rm -v "$TMP:/work:ro" platform/postgres:18 pg_restore -f - /work/farm.dump)
	if grep -qi 'testperson' <<<"$sql"; then fail "sanitized farm dump still contains the subscriber's email"
	else pass "sanitized farm dump has no subscriber emails"; fi
else
	fail "could not download farm.dump"
fi

key=$(awk '/-e2e\/umami.dump$/ { print $4 }' <<<"$listing")
if [[ -n $key ]] && quiet aws_s3 s3 cp "s3://dumps/$key" /work/umami.dump; then
	sql=$(docker run --rm -v "$TMP:/work:ro" platform/postgres:18 pg_restore -f - /work/umami.dump)
	if grep -qi 'testperson' <<<"$sql"; then fail "sanitized umami dump still has visits"
	else pass "sanitized umami dump has no visits"; fi
	grep -q '01_init' <<<"$sql" && pass "umami's migration history kept" || fail "umami's migration history missing"
else
	fail "could not download umami.dump"
fi

echo
if ((failures)); then echo "$failures check(s) failed"; exit 1; fi
echo "All checks passed"
