import type { Kysely } from 'kysely'

// The browser sends a key with each order submit, so a double click or a retried request returns
// the order already placed instead of creating a second one.
export async function up(db: Kysely<any>): Promise<void> {
	await db.schema
		.alterTable('orders')
		.addColumn('idempotency_key', 'varchar(64)', col => col.unique())
		.execute()
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.alterTable('orders').dropColumn('idempotency_key').execute()
}
