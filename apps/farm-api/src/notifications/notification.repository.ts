// Every database query for emails about orders: the outbox (order_messages, daily_summaries) and
// the order details an email is rendered from.
import { sql, type Kysely } from 'kysely'
import type { Database, OrderMessageKind, RunMessageKind } from '../database.js'
import { TIME_ZONE } from '../time.js'

type Db = Kysely<Database>

// Owed once per order and kind: queuing again is a no-op. Due from `now`.
export async function queueMessages(
	trx: Db,
	orderId: string,
	kinds: OrderMessageKind[],
	now: Date,
) {
	await trx
		.insertInto('order_messages')
		.values(kinds.map(kind => ({ order_id: orderId, kind, next_attempt_at: now })))
		.onConflict(oc => oc.doNothing())
		.execute()
}

// Reminders are due at 9am New York time the day before pickup, for confirmed orders placed
// before then whose pickup hasn't started. (An order placed later already has its confirmation.)
export async function queueDueReminders(db: Db, now: Date) {
	const dayBefore = sql`((s.pickup_start at time zone ${TIME_ZONE})::date - 1)`
	const remindAt = sql<Date>`((${dayBefore} + time '09:00') at time zone ${TIME_ZONE})`
	const result = await db
		.insertInto('order_messages')
		.columns(['order_id', 'kind', 'next_attempt_at'])
		.expression(eb =>
			eb
				.selectFrom('orders as o')
				.innerJoin('stops as s', 's.id', 'o.stop_id')
				.select([
					'o.id',
					sql<OrderMessageKind>`'reminder'::order_message_kind`.as('kind'),
					sql<Date>`${now}::timestamptz`.as('next_attempt_at'),
				])
				.where('o.status', '=', 'confirmed')
				.where('s.pickup_start', '>', now)
				.where(remindAt, '<=', now)
				.where('o.created_at', '<', remindAt),
		)
		.onConflict(oc => oc.doNothing())
		.executeTakeFirst()
	return Number(result.numInsertedOrUpdatedRows ?? 0)
}

export const findDueMessages = (db: Db, now: Date, limit: number) =>
	db
		.selectFrom('order_messages')
		.select(['order_id', 'kind', 'attempts'])
		.where('status', '=', 'pending')
		.where('next_attempt_at', '<=', now)
		.orderBy('next_attempt_at')
		.limit(limit)
		.execute()

// --- Daily summaries

export const findSummary = (db: Db, day: string) =>
	db.selectFrom('daily_summaries').select('status').where('day', '=', day).executeTakeFirst()

// Pending (due from `now`), or skipped with the reason. Once per day: a second call is a no-op.
export async function insertSummary(
	db: Db,
	day: string,
	now: Date,
	skipReason: string | null = null,
) {
	await db
		.insertInto('daily_summaries')
		.values({
			day,
			next_attempt_at: now,
			...(skipReason && { status: 'skipped', last_error: skipReason }),
		})
		.onConflict(oc => oc.doNothing())
		.execute()
}

export const findDueSummaries = (db: Db, now: Date, limit: number) =>
	db
		.selectFrom('daily_summaries')
		.select([sql<string>`day::text`.as('day'), 'attempts'])
		.where('status', '=', 'pending')
		.where('next_attempt_at', '<=', now)
		.orderBy('day')
		.limit(limit)
		.execute()

// Orders placed in [from, to): new ones and payments that didn't go through
export const findOrdersPlacedBetween = (db: Db, from: Date, to: Date) =>
	db
		.selectFrom('orders as o')
		.innerJoin('delivery_runs as r', 'r.id', 'o.run_id')
		.innerJoin('stops as s', 's.id', 'o.stop_id')
		.select([
			'o.id',
			'o.short_code',
			'o.status',
			'o.name',
			'o.est_total_cents',
			'o.created_at',
			'r.id as run_id',
			'r.name as run_name',
			'r.order_deadline',
			's.name as stop_name',
		])
		.where('o.created_at', '>=', from)
		.where('o.created_at', '<', to)
		.where('o.status', 'in', ['confirmed', 'failed', 'pending'])
		.orderBy('r.order_deadline')
		.orderBy('o.created_at')
		.execute()

export type PlacedOrderRow = Awaited<ReturnType<typeof findOrdersPlacedBetween>>[number]

// Confirmed orders on these runs placed before `asOf`: the runs' totals as they stood then (so a
// retried summary is the same email)
export async function findRunTotals(db: Db, runIds: number[], asOf: Date) {
	if (!runIds.length) return { orders: [], items: [] }
	const confirmed = (eb: Db) =>
		eb
			.selectFrom('orders as o')
			.where('o.run_id', 'in', runIds)
			.where('o.status', '=', 'confirmed')
			.where('o.created_at', '<', asOf)
	const [orders, items] = await Promise.all([
		confirmed(db)
			.innerJoin('stops as s', 's.id', 'o.stop_id')
			.select([
				'o.id',
				'o.run_id',
				'o.est_total_cents',
				'o.deposit_cents',
				's.name as stop_name',
				's.sort',
			])
			.orderBy('s.sort')
			.orderBy('s.id')
			.execute(),
		confirmed(db)
			.innerJoin('order_lines as l', 'l.order_id', 'o.id')
			.leftJoin('run_menu_items as m', join =>
				join
					.onRef('m.square_variation_id', '=', 'l.square_variation_id')
					.onRef('m.run_id', '=', 'o.run_id'),
			)
			.select([
				'o.run_id',
				'l.item_name',
				'l.variation_name',
				'l.pricing',
				sql<number>`sum(l.qty)::int`.as('qty'),
			])
			.groupBy(['o.run_id', 'l.item_name', 'l.variation_name', 'l.pricing', 'm.sort'])
			.orderBy('m.sort')
			.orderBy('l.item_name')
			.execute(),
	])
	return { orders, items }
}

export type RunTotalsRows = Awaited<ReturnType<typeof findRunTotals>>

// Farm updates subscribers who signed up in [from, to) and were still subscribed at `to` (so a
// retried summary is the same email). Re-subscribing keeps the first signup date, so someone coming
// back isn't new.
export const findSubscribersBetween = (db: Db, from: Date, to: Date) =>
	db
		.selectFrom('subscriber')
		.select(['email', 'source', 'created_at'])
		.where('created_at', '>=', from)
		.where('created_at', '<', to)
		.where(eb => eb.or([eb('unsubscribed_at', 'is', null), eb('unsubscribed_at', '>=', to)]))
		.orderBy('created_at')
		.execute()

export type NewSubscriberRow = Awaited<ReturnType<typeof findSubscribersBetween>>[number]

// How many were subscribed at `at`
export async function countSubscribersAt(db: Db, at: Date) {
	const row = await db
		.selectFrom('subscriber')
		.select(eb => eb.fn.countAll<string>().as('count'))
		.where('created_at', '<', at)
		.where(eb => eb.or([eb('unsubscribed_at', 'is', null), eb('unsubscribed_at', '>=', at)]))
		.executeTakeFirstOrThrow()
	return Number(row.count)
}

// The lines of these orders (for the summary's list of new orders)
export async function findLinesOf(db: Db, orderIds: string[]) {
	if (!orderIds.length) return []
	return db
		.selectFrom('order_lines')
		.select(['order_id', 'item_name', 'variation_name', 'qty', 'pricing'])
		.where('order_id', 'in', orderIds)
		.orderBy('item_name')
		.execute()
}

// --- Delivery state, for either table: they share the delivery columns

export type DeliveryTarget =
	| { table: 'order_messages'; order_id: string; kind: OrderMessageKind }
	| { table: 'daily_summaries'; day: string }
	| { table: 'run_messages'; run_id: number; kind: RunMessageKind }
	| { table: 'update_recipients'; id: number }

// Only a pending row changes: one already settled isn't touched by a late or repeated answer.
function updatePending(db: Db, target: DeliveryTarget) {
	const messages = (t: Extract<DeliveryTarget, { table: 'order_messages' }>) =>
		db
			.updateTable('order_messages')
			.where('order_id', '=', t.order_id)
			.where('kind', '=', t.kind)
			.where('status', '=', 'pending')
	if (target.table === 'order_messages') return messages(target)
	// The same columns are set on every table, so the other queries can share the messages' type.
	if (target.table === 'update_recipients') {
		return db
			.updateTable('update_recipients')
			.where('id', '=', target.id)
			.where('status', '=', 'pending') as unknown as ReturnType<typeof messages>
	}
	if (target.table === 'run_messages') {
		return db
			.updateTable('run_messages')
			.where('run_id', '=', target.run_id)
			.where('kind', '=', target.kind)
			.where('status', '=', 'pending') as unknown as ReturnType<typeof messages>
	}
	return db
		.updateTable('daily_summaries')
		.where('day', '=', target.day)
		.where('status', '=', 'pending') as unknown as ReturnType<typeof messages>
}

export async function markSent(db: Db, key: DeliveryTarget, providerId: string | null, now: Date) {
	await updatePending(db, key)
		.set(eb => ({
			status: 'sent',
			attempts: eb('attempts', '+', 1),
			provider_id: providerId,
			sent_at: now,
			last_error: null,
		}))
		.execute()
}

export async function markRetry(db: Db, key: DeliveryTarget, error: string, nextAttemptAt: Date) {
	await updatePending(db, key)
		.set(eb => ({
			attempts: eb('attempts', '+', 1),
			last_error: error,
			next_attempt_at: nextAttemptAt,
		}))
		.execute()
}

// Failed: tried and given up. Skipped: not sent on purpose (email not set up, no longer relevant).
export async function markClosed(
	db: Db,
	key: DeliveryTarget,
	status: 'failed' | 'skipped',
	reason: string,
) {
	await updatePending(db, key)
		.set(eb => ({
			status,
			last_error: reason,
			attempts: status === 'failed' ? eb('attempts', '+', 1) : eb.ref('attempts'),
		}))
		.execute()
}

// The order a message is about, with its run, stop and lines in menu order
export async function findOrderForMessage(db: Db, orderId: string) {
	const order = await db
		.selectFrom('orders as o')
		.innerJoin('delivery_runs as r', 'r.id', 'o.run_id')
		.innerJoin('stops as s', 's.id', 'o.stop_id')
		.select([
			'o.id',
			'o.run_id',
			'o.short_code',
			'o.name',
			'o.email',
			'o.status',
			'o.est_total_cents',
			'o.deposit_cents',
			'o.created_at',
			'r.name as run_name',
			'r.order_deadline',
			's.name as stop_name',
			's.address',
			's.instructions',
			's.pickup_start',
			's.pickup_end',
		])
		.where('o.id', '=', orderId)
		.executeTakeFirst()
	if (!order) return undefined
	const lines = await db
		.selectFrom('order_lines as l')
		.leftJoin('run_menu_items as m', join =>
			join
				.onRef('m.square_variation_id', '=', 'l.square_variation_id')
				.on('m.run_id', '=', order.run_id),
		)
		.select(['l.item_name', 'l.variation_name', 'l.qty', 'l.pricing', 'l.est_price_cents'])
		.where('l.order_id', '=', orderId)
		.orderBy('m.sort')
		.orderBy('l.item_name')
		.execute()
	return { ...order, lines }
}

export type OrderForMessage = NonNullable<Awaited<ReturnType<typeof findOrderForMessage>>>

// Where each message for these orders got to (for the admin's orders list)
export async function findMessagesForOrders(db: Db, orderIds: string[]) {
	if (!orderIds.length) return []
	return db
		.selectFrom('order_messages')
		.select(['order_id', 'kind', 'status', 'attempts', 'last_error', 'sent_at'])
		.where('order_id', 'in', orderIds)
		.execute()
}

export type OrderMessageRow = Awaited<ReturnType<typeof findMessagesForOrders>>[number]

// --- The owner's emails about a run

// Owed once per run and kind: queuing again is a no-op. Due from `now`.
export async function queueRunMessages(trx: Db, runId: number, kinds: RunMessageKind[], now: Date) {
	await trx
		.insertInto('run_messages')
		.values(kinds.map(kind => ({ run_id: runId, kind, next_attempt_at: now })))
		.onConflict(oc => oc.doNothing())
		.execute()
}

export const findDueRunMessages = (db: Db, now: Date, limit: number) =>
	db
		.selectFrom('run_messages')
		.select(['run_id', 'kind', 'attempts'])
		.where('status', '=', 'pending')
		.where('next_attempt_at', '<=', now)
		.orderBy('next_attempt_at')
		.limit(limit)
		.execute()

export const findRunForMessage = (db: Db, runId: number) =>
	db
		.selectFrom('delivery_runs')
		.select(['id', 'name', 'status', 'order_deadline', 'closed_at'])
		.where('id', '=', runId)
		.executeTakeFirst()

export type RunForMessage = NonNullable<Awaited<ReturnType<typeof findRunForMessage>>>

// Is any run taking orders now?
export async function hasOpenRun(db: Db, now: Date) {
	const run = await db
		.selectFrom('delivery_runs')
		.select('id')
		.where('status', '=', 'open')
		.where('order_deadline', '>', now)
		.executeTakeFirst()
	return Boolean(run)
}
