-- Scrubs personal data from a restored copy of the farm database (run by restore-test.sh).
--   psql -v ON_ERROR_STOP=1 -d farm -f sanitize/farm.sql
--
-- Kept: signup and unsubscribe dates and the page each signup came from; delivery runs, stops and
-- menus (business data); orders' runs, stops, lines, totals, statuses and order numbers.
-- Replaced: subscriber email addresses become 'subscriber-<id>@example.com', and unsubscribe tokens
-- are regenerated so a dump can't be used to unsubscribe real people. Customers' names, emails and
-- phones on orders become placeholders from the order number, and Square payment IDs are replaced.
-- Order messages keep their kinds, statuses and times; the providers' error text (which can quote
-- the customer's address) is cleared.

\set ON_ERROR_STOP on

BEGIN;

-- 1. Refuse to run if the schema has text columns nobody has reviewed. A new migration that adds
--    one must also add it here, either sanitized below or listed as safe.
DO $$
DECLARE
	reviewed text[] := ARRAY[
		-- sanitized below
		'subscriber.email', 'subscriber.unsubscribe_token',
		'orders.name', 'orders.email', 'orders.phone', 'orders.square_payment_id',
		'order_messages.last_error', 'daily_summaries.last_error', 'run_messages.last_error',
		-- safe: a path on the farm site
		'subscriber.source',
		-- safe: business data (run and stop names, public pickup addresses) and Square catalog copies
		'delivery_runs.name', 'stops.name', 'stops.address', 'stops.instructions',
		'run_menu_items.square_item_id', 'run_menu_items.square_variation_id', 'run_menu_items.item_name',
		'run_menu_items.variation_name', 'run_menu_items.description', 'run_menu_items.image_urls',
		'run_menu_items.category',
		-- safe: order identifiers (idempotency_key is a random UUID from the browser) and what was ordered
		'orders.id', 'orders.short_code', 'orders.idempotency_key',
		'order_lines.order_id', 'order_lines.square_variation_id', 'order_lines.item_name', 'order_lines.variation_name',
		-- safe: which order an email is about, and Resend's ID for it
		'order_messages.order_id', 'order_messages.provider_id', 'daily_summaries.provider_id',
		'run_messages.provider_id',
		'kysely_migration.name', 'kysely_migration.timestamp', 'kysely_migration_lock.id'
	];
	unreviewed text;
BEGIN
	-- Base tables only: views (such as pg_stat_statements) hold no data of their own.
	SELECT string_agg(c.table_name || '.' || c.column_name, ', ' ORDER BY c.table_name, c.column_name)
	INTO unreviewed
	FROM information_schema.columns c
	JOIN information_schema.tables t USING (table_schema, table_name)
	WHERE t.table_type = 'BASE TABLE'
		AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
		-- uuid too: unsubscribe tokens are secrets.
		AND c.data_type IN ('text', 'character varying', 'character', 'json', 'jsonb', 'ARRAY', 'bytea', 'uuid')
		AND c.table_name || '.' || c.column_name <> ALL (reviewed);
	IF unreviewed IS NOT NULL THEN
		RAISE EXCEPTION 'sanitize/farm.sql has not reviewed these columns: %', unreviewed
			USING HINT = 'Add each to sanitize/farm.sql: scrub it, or list it as safe.';
	END IF;
END $$;

-- 2. Subscribers. Two steps so a real address already called 'subscriber-7@example.com' can't
--    collide mid-update.
UPDATE subscriber SET email = '__sanitizing_' || id;
UPDATE subscriber SET email = 'subscriber-' || id || '@example.com', unsubscribe_token = gen_random_uuid();

-- 3. Customers on orders: placeholders tied to the order number, so orders stay distinguishable.
UPDATE orders
SET name = 'Customer ' || short_code,
	email = 'order-' || lower(short_code) || '@example.com',
	phone = '555-0100',
	square_payment_id = CASE WHEN square_payment_id IS NULL THEN NULL ELSE 'sanitized-' || short_code END;
-- A provider's error can quote the address it was sending to
UPDATE order_messages SET last_error = NULL;
UPDATE daily_summaries SET last_error = NULL;
UPDATE run_messages SET last_error = NULL;

-- 4. Query statistics can hold text from before the scrub.
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements')
		AND current_setting('shared_preload_libraries') ~ '\mpg_stat_statements\M' THEN
		PERFORM pg_stat_statements_reset();
	END IF;
END $$;

-- 5. Check the result before committing.
DO $$
BEGIN
	IF EXISTS (SELECT 1 FROM subscriber WHERE email !~ '^subscriber-[0-9]+@example\.com$') THEN
		RAISE EXCEPTION 'subscriber rows were not sanitized';
	END IF;
	IF EXISTS (SELECT 1 FROM orders WHERE name <> 'Customer ' || short_code OR email <> 'order-' || lower(short_code) || '@example.com'
		OR phone <> '555-0100' OR square_payment_id !~ '^sanitized-') THEN
		RAISE EXCEPTION 'order rows were not sanitized';
	END IF;
	IF EXISTS (SELECT 1 FROM order_messages WHERE last_error IS NOT NULL)
		OR EXISTS (SELECT 1 FROM daily_summaries WHERE last_error IS NOT NULL)
		OR EXISTS (SELECT 1 FROM run_messages WHERE last_error IS NOT NULL) THEN
		RAISE EXCEPTION 'email outbox rows were not sanitized';
	END IF;
END $$;

COMMIT;

-- 6. Rewrite the tables so the old row versions (which still hold the original text) are removed
--    from disk, not just hidden.
VACUUM (FULL, ANALYZE) subscriber, orders, order_messages, daily_summaries, run_messages;
