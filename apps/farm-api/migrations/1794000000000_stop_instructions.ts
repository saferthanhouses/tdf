import type { Kysely } from 'kysely'

// Optional pickup instructions for a stop ("By the north gate; look for the white van"), shown to
// customers with the address: on /order and in their confirmation and reminder.
export async function up(db: Kysely<any>): Promise<void> {
	await db.schema.alterTable('stops').addColumn('instructions', 'varchar(1000)').execute()
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.alterTable('stops').dropColumn('instructions').execute()
}
