// Every database query for the sold-out sync: the open runs' menus and their sold_out flags.
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'

type Db = Kysely<Database>

// Each open run's menu rows, with what the menu says now
export const findOpenMenuRows = (db: Db) =>
	db
		.selectFrom('run_menu_items as m')
		.innerJoin('delivery_runs as r', 'r.id', 'm.run_id')
		.select(['m.run_id', 'm.square_variation_id', 'm.item_name', 'm.sold_out'])
		.where('r.status', '=', 'open')
		.execute()

export type OpenMenuRow = Awaited<ReturnType<typeof findOpenMenuRows>>[number]

export async function setSoldOut(db: Db, runId: number, variationId: string, soldOut: boolean) {
	await db
		.updateTable('run_menu_items')
		.set({ sold_out: soldOut })
		.where('run_id', '=', runId)
		.where('square_variation_id', '=', variationId)
		.execute()
}
