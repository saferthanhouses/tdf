-- Empties a restored copy of the umami (analytics) database (run by restore-test.sh).
--   psql -v ON_ERROR_STOP=1 -d umami -f sanitize/umami.sql
--
-- Umami's schema is its own (Prisma migrations in the image), so rather than review its columns this
-- keeps only the schema and the migration history: visitors' sessions and events (pages, referrers,
-- cities) and the dashboard's users and password hashes are all removed. The dump still restores
-- into a database Umami can start on.

\set ON_ERROR_STOP on

BEGIN;

DO $$
DECLARE
	tables text;
BEGIN
	SELECT string_agg(format('%I.%I', schemaname, tablename), ', ')
	INTO tables
	FROM pg_tables
	WHERE schemaname NOT IN ('pg_catalog', 'information_schema') AND tablename <> '_prisma_migrations';
	IF tables IS NOT NULL THEN
		EXECUTE 'TRUNCATE ' || tables || ' CASCADE';
	END IF;
END
$$;

COMMIT;
