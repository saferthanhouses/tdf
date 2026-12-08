import type { Kysely } from 'kysely'

// The Square category each menu item is listed under on /order, copied with the rest of the menu
// when a run opens. Null: the item has no category (listed under "Other"), or the run opened before
// categories were copied.
export async function up(db: Kysely<any>): Promise<void> {
	await db.schema.alterTable('run_menu_items').addColumn('category', 'varchar(255)').execute()
}

export async function down(db: Kysely<any>): Promise<void> {
	await db.schema.alterTable('run_menu_items').dropColumn('category').execute()
}
