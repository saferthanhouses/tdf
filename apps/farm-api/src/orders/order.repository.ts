// Every database query customer ordering makes. Functions take the database or a transaction, so the
// service decides what runs together and what's locked.
import type { Insertable, Kysely } from 'kysely'
import type { Database, OrderLineTable, OrderTable } from '../database.js'

type Db = Kysely<Database>

// The earliest open run whose deadline hasn't passed: the one /order shows.
export const findCurrentRun = (db: Db, now: Date) =>
	db
		.selectFrom('delivery_runs')
		.selectAll()
		.where('status', '=', 'open')
		.where('order_deadline', '>', now)
		.orderBy('order_deadline')
		.orderBy('id')
		.limit(1)
		.executeTakeFirst()

export const findStops = (db: Db, runId: number) =>
	db
		.selectFrom('stops')
		.selectAll()
		.where('run_id', '=', runId)
		.orderBy('sort')
		.orderBy('id')
		.execute()

// The run's menu, items then variations in display order
export const findMenu = (db: Db, runId: number) =>
	db.selectFrom('run_menu_items').selectAll().where('run_id', '=', runId).orderBy('sort').execute()

export const findMenuItems = (db: Db, runId: number, variationIds: string[]) =>
	db
		.selectFrom('run_menu_items')
		.selectAll()
		.where('run_id', '=', runId)
		.where('square_variation_id', 'in', variationIds)
		.execute()

// FOR SHARE: the admin's menu refresh takes FOR UPDATE, so a refresh and an order can't interleave.
export const lockRunForOrder = (trx: Db, runId: number) =>
	trx.selectFrom('delivery_runs').selectAll().where('id', '=', runId).forShare().executeTakeFirst()

export const findStopInRun = (trx: Db, stopId: number, runId: number) =>
	trx
		.selectFrom('stops')
		.select('id')
		.where('id', '=', stopId)
		.where('run_id', '=', runId)
		.executeTakeFirst()

export async function markSoldOut(db: Db, runId: number, variationIds: string[]) {
	await db
		.updateTable('run_menu_items')
		.set({ sold_out: true })
		.where('run_id', '=', runId)
		.where('square_variation_id', 'in', variationIds)
		.execute()
}

export async function findOrderIdByIdempotencyKey(db: Db, key: string) {
	return (
		await db.selectFrom('orders').select('id').where('idempotency_key', '=', key).executeTakeFirst()
	)?.id
}

export async function insertOrder(
	trx: Db,
	order: Insertable<OrderTable>,
	lines: Omit<Insertable<OrderLineTable>, 'order_id'>[],
) {
	const { id } = await trx
		.insertInto('orders')
		.values(order)
		.returning('id')
		.executeTakeFirstOrThrow()
	await trx
		.insertInto('order_lines')
		.values(lines.map(l => ({ ...l, order_id: id })))
		.execute()
	return id
}

// An order with its run and stop, and its lines in menu order (like the order page showed them)
export async function findOrderWithLines(db: Db, orderId: string) {
	const order = await db
		.selectFrom('orders as o')
		.innerJoin('delivery_runs as r', 'r.id', 'o.run_id')
		.innerJoin('stops as s', 's.id', 'o.stop_id')
		.select([
			'o.id',
			'o.run_id',
			'o.short_code',
			'o.est_total_cents',
			'o.deposit_cents',
			'r.name as run_name',
			'r.order_deadline',
			's.name as stop_name',
			's.address',
			's.pickup_start',
			's.pickup_end',
		])
		.where('o.id', '=', orderId)
		.executeTakeFirstOrThrow()
	const lines = await db
		.selectFrom('order_lines as l')
		.leftJoin('run_menu_items as m', join =>
			join
				.onRef('m.square_variation_id', '=', 'l.square_variation_id')
				.on('m.run_id', '=', order.run_id),
		)
		.selectAll('l')
		.where('l.order_id', '=', orderId)
		.orderBy('m.sort')
		.orderBy('l.item_name')
		.execute()
	return { order, lines }
}

export type OrderWithLines = Awaited<ReturnType<typeof findOrderWithLines>>
