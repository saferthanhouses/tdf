// Every database query for delivery runs, their stops and menus. Functions take the database or a
// transaction, so the service decides what runs together and what's locked.
import { sql, type Insertable, type Kysely, type Updateable } from 'kysely'
import type { Database, DeliveryRunTable, RunMenuItemTable, StopTable } from '../database.js'

type Db = Kysely<Database>

// count(*) is a bigint, which pg returns as a string; these counts are small.
const count = sql<number>`count(*)::int`.as('n')

export const findRuns = (db: Db) =>
	db
		.selectFrom('delivery_runs as r')
		.select(['r.id', 'r.name', 'r.status', 'r.order_deadline', 'r.deposit_cents'])
		.select(eb => [
			eb.selectFrom('stops').whereRef('stops.run_id', '=', 'r.id').select(count).as('stop_count'),
			eb
				.selectFrom('run_menu_items')
				.whereRef('run_menu_items.run_id', '=', 'r.id')
				.select(count)
				.as('item_count'),
			eb
				.selectFrom('orders')
				.whereRef('orders.run_id', '=', 'r.id')
				.select(count)
				.as('order_count'),
		])
		.orderBy('r.order_deadline', 'desc')
		.execute()

export const findRun = (db: Db, runId: number) =>
	db.selectFrom('delivery_runs').selectAll().where('id', '=', runId).executeTakeFirst()

// Locks the run for the rest of the transaction, so its status can't change underneath us.
export const lockRun = (trx: Db, runId: number) =>
	trx.selectFrom('delivery_runs').selectAll().where('id', '=', runId).forUpdate().executeTakeFirst()

export const insertRun = async (db: Db, values: Insertable<DeliveryRunTable>) =>
	(await db.insertInto('delivery_runs').values(values).returning('id').executeTakeFirstOrThrow()).id

export async function updateRunRow(db: Db, runId: number, values: Updateable<DeliveryRunTable>) {
	await db.updateTable('delivery_runs').set(values).where('id', '=', runId).execute()
}

export async function countOrders(db: Db, runId: number) {
	const { n } = await db
		.selectFrom('orders')
		.where('run_id', '=', runId)
		.select(count)
		.executeTakeFirstOrThrow()
	return n
}

// --- Stops

export const findStops = (db: Db, runId: number) =>
	db
		.selectFrom('stops')
		.selectAll()
		.where('run_id', '=', runId)
		.orderBy('sort')
		.orderBy('id')
		.execute()

export const findStop = (db: Db, runId: number, stopId: number) =>
	db
		.selectFrom('stops')
		.selectAll()
		.where('id', '=', stopId)
		.where('run_id', '=', runId)
		.executeTakeFirst()

type StopValues = Omit<Insertable<StopTable>, 'run_id' | 'sort'>

// Last in the run's list
export const insertStop = async (db: Db, runId: number, values: StopValues) =>
	(
		await db
			.insertInto('stops')
			.values(eb => ({
				...values,
				run_id: runId,
				sort: eb
					.selectFrom('stops')
					.where('run_id', '=', runId)
					.select(sql<number>`coalesce(max(sort) + 1, 0)`.as('s')),
			}))
			.returning('id')
			.executeTakeFirstOrThrow()
	).id

export async function updateStopRow(db: Db, stopId: number, values: Updateable<StopTable>) {
	await db.updateTable('stops').set(values).where('id', '=', stopId).execute()
}

export async function deleteStopRow(db: Db, stopId: number) {
	await db.deleteFrom('stops').where('id', '=', stopId).execute()
}

// --- Menu

export const findMenu = (db: Db, runId: number) =>
	db.selectFrom('run_menu_items').selectAll().where('run_id', '=', runId).orderBy('sort').execute()

export async function replaceMenu(db: Db, runId: number, rows: Insertable<RunMenuItemTable>[]) {
	await db.deleteFrom('run_menu_items').where('run_id', '=', runId).execute()
	await db.insertInto('run_menu_items').values(rows).execute()
}

// Orders (any status) per stop of the run: stop id -> count
export async function countOrdersByStop(db: Db, runId: number) {
	const rows = await db
		.selectFrom('orders')
		.select(['stop_id', count])
		.where('run_id', '=', runId)
		.groupBy('stop_id')
		.execute()
	return new Map(rows.map(r => [r.stop_id, r.n]))
}

// Open runs whose deadline has passed, locked for closing. SKIP LOCKED: a run another closer (or an
// order being placed) holds is picked up next round.
export const lockDueRuns = (trx: Db, now: Date) =>
	trx
		.selectFrom('delivery_runs')
		.selectAll()
		.where('status', '=', 'open')
		.where('order_deadline', '<=', now)
		.forUpdate()
		.skipLocked()
		.execute()

// Is any run still taking orders?
export async function hasOpenRun(db: Db, now: Date) {
	const run = await db
		.selectFrom('delivery_runs')
		.select('id')
		.where('status', '=', 'open')
		.where('order_deadline', '>', now)
		.executeTakeFirst()
	return Boolean(run)
}
