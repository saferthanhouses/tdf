// Every database query for messages about orders: the outbox (order_messages) and the order
// details a message is rendered from.
import { sql, type Kysely } from 'kysely'
import type { Database, OrderMessageKind } from '../database.js'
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
	const remindAt = sql<Date>`((((s.pickup_start at time zone ${TIME_ZONE})::date - 1) + time '09:00') at time zone ${TIME_ZONE})`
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

type MessageKey = { order_id: string; kind: OrderMessageKind }

const updateMessage = (db: Db, { order_id, kind }: MessageKey) =>
	db
		.updateTable('order_messages')
		.where('order_id', '=', order_id)
		.where('kind', '=', kind)
		.where('status', '=', 'pending')

export async function markSent(db: Db, key: MessageKey, providerId: string | null, now: Date) {
	await updateMessage(db, key)
		.set(eb => ({
			status: 'sent',
			attempts: eb('attempts', '+', 1),
			provider_id: providerId,
			sent_at: now,
			last_error: null,
		}))
		.execute()
}

export async function markRetry(db: Db, key: MessageKey, error: string, nextAttemptAt: Date) {
	await updateMessage(db, key)
		.set(eb => ({
			attempts: eb('attempts', '+', 1),
			last_error: error,
			next_attempt_at: nextAttemptAt,
		}))
		.execute()
}

// Failed: tried and given up. Skipped: not sent on purpose (channel not set up, no longer relevant).
export async function markClosed(
	db: Db,
	key: MessageKey,
	status: 'failed' | 'skipped',
	reason: string,
) {
	await updateMessage(db, key)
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
