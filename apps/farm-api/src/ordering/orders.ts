// Placing an order (POST /api/orders), in one request: check everything against server-side data
// (what the page showed may be stale), save the order as pending, charge the deposit, then mark it
// confirmed, or failed if the card was declined.
import { randomInt } from 'node:crypto'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import type { Database, MenuPricing } from '../database.js'
import { formatNy, formatWindow } from '../time.js'
import type { Charge } from './payments.js'
import type { SoldOutCheck } from './soldOut.js'

type Db = Kysely<Database>

// A rule the order broke. 402: the card was declined (fix it and try again); 409: the run or menu
// changed (refresh and look again); 422: fix the input; 503: try again.
export class OrderError extends Error {
	constructor(
		readonly status: 402 | 409 | 422 | 503,
		readonly code: string,
		message: string,
		readonly details?: Record<string, unknown>,
	) {
		super(message)
	}
}

// 10 digits, optionally with a leading 1 and any punctuation: US numbers only.
const phone = z
	.string()
	.trim()
	.transform(s => s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''))
	.refine(d => /^[2-9]\d{2}[2-9]\d{6}$/.test(d), 'Enter a 10-digit US phone number')
	.transform(d => `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`)

export const orderInput = z.object({
	runId: z.number().int().positive(),
	stopId: z.number().int().positive(),
	lines: z
		.array(z.object({ variationId: z.string().min(1).max(64), qty: z.number().int().min(1).max(999) }))
		.min(1, 'Choose at least one item')
		.max(100)
		.refine(ls => new Set(ls.map(l => l.variationId)).size === ls.length, 'Each item can only be listed once'),
	name: z.string().trim().min(1, 'Enter your name').max(255),
	email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')),
	phone,
	// One per attempt: a repeat of the same attempt (double click, network retry) can't order twice
	idempotencyKey: z.string().min(8).max(64),
	// From the Web Payments SDK's card form; the card itself never reaches us
	cardToken: z.string().min(1, 'Enter your card details').max(500),
})
export type OrderInput = z.infer<typeof orderInput>

export interface PlacedOrder {
	orderNumber: string
	status: 'confirmed'
	run: { name: string; deadlineText: string }
	stop: { name: string; address: string; windowText: string }
	lines: {
		variationId: string
		itemName: string
		variationName: string
		qty: number
		pricing: MenuPricing
		estPriceCents: number // each
		lineTotalCents: number
	}[]
	estTotalCents: number
	depositCents: number
	balanceCents: number // estimated, paid at pickup
}

// Order numbers people read out at pickup: no 0/O, 1/I/L.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const newOrderNumber = () => Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')

async function summary(db: Db, orderId: string): Promise<PlacedOrder> {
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
	// In menu order, like the order page showed them
	const lines = await db
		.selectFrom('order_lines as l')
		.leftJoin('run_menu_items as m', join =>
			join.onRef('m.square_variation_id', '=', 'l.square_variation_id').on('m.run_id', '=', order.run_id),
		)
		.selectAll('l')
		.where('l.order_id', '=', orderId)
		.orderBy('m.sort')
		.orderBy('l.item_name')
		.execute()
	return {
		orderNumber: order.short_code,
		status: 'confirmed',
		run: { name: order.run_name, deadlineText: formatNy(order.order_deadline) },
		stop: { name: order.stop_name, address: order.address, windowText: formatWindow(order.pickup_start, order.pickup_end) },
		lines: lines.map(l => ({
			variationId: l.square_variation_id,
			itemName: l.item_name,
			variationName: l.variation_name,
			qty: l.qty,
			pricing: l.pricing,
			estPriceCents: l.est_price_cents,
			lineTotalCents: l.est_price_cents * l.qty,
		})),
		estTotalCents: order.est_total_cents,
		depositCents: order.deposit_cents,
		balanceCents: Math.max(order.est_total_cents - order.deposit_cents, 0),
	}
}

const isUniqueViolation = (err: unknown, constraint: string) =>
	(err as { code?: string; constraint?: string }).code === '23505' && (err as { constraint?: string }).constraint === constraint

export interface PlaceDeps {
	checkSoldOut: SoldOutCheck
	charge: Charge
	now?: Date
	orderNumber?: () => string
}

export async function placeOrder(db: Db, input: OrderInput, deps: PlaceDeps): Promise<PlacedOrder> {
	// A repeat of this attempt (double click, retried request) gets what the first one did.
	const existing = await db
		.selectFrom('orders')
		.select(['id', 'status'])
		.where('idempotency_key', '=', input.idempotencyKey)
		.executeTakeFirst()
	if (existing?.status === 'confirmed') return summary(db, existing.id)
	if (existing && existing.status !== 'pending') {
		throw new OrderError(402, 'payment_failed', "That payment didn't go through. Please check your card details and try again.")
	}
	// Pending: the first attempt got no answer from Square. Charging again with the same order is
	// safe: the order ID is the payment's idempotency key.
	const orderId = existing?.id ?? (await createPendingOrder(db, input, deps))
	return settle(db, orderId, input.cardToken, deps.charge)
}

// Charges the deposit for a pending order, then marks it confirmed, or failed if the card was
// declined. With no answer from Square it stays pending, for the customer to retry.
async function settle(db: Db, orderId: string, cardToken: string, charge: Charge): Promise<PlacedOrder> {
	const order = await db
		.selectFrom('orders as o')
		.innerJoin('delivery_runs as r', 'r.id', 'o.run_id')
		.innerJoin('stops as s', 's.id', 'o.stop_id')
		.select(['o.status', 'o.short_code', 'o.deposit_cents', 'o.email', 'r.name as run_name', 's.name as stop_name'])
		.where('o.id', '=', orderId)
		.executeTakeFirstOrThrow()
	if (order.status === 'confirmed') return summary(db, orderId)

	const result = await charge({
		orderId,
		amountCents: order.deposit_cents,
		sourceId: cardToken,
		note: `Deposit – order #${order.short_code} – ${order.run_name}/${order.stop_name}`,
		email: order.email,
	})
	if (result.outcome === 'paid') {
		await db
			.updateTable('orders')
			.set({ status: 'confirmed', square_payment_id: result.paymentId })
			.where('id', '=', orderId)
			.where('status', '=', 'pending')
			.execute()
		return summary(db, orderId)
	}
	if (result.outcome === 'declined') {
		await db.updateTable('orders').set({ status: 'failed' }).where('id', '=', orderId).where('status', '=', 'pending').execute()
		throw new OrderError(402, 'payment_failed', result.message, { cardCode: result.code })
	}
	console.error(`deposit for order ${order.short_code} has no answer from Square (${result.detail}); left pending`)
	throw new OrderError(503, 'payment_unknown', "We couldn't confirm your payment. Please try again: you won't be charged twice.")
}

// Checks the order and saves it as pending. Returns its ID.
async function createPendingOrder(
	db: Db,
	input: OrderInput,
	{ checkSoldOut, now = new Date(), orderNumber = newOrderNumber }: PlaceDeps,
): Promise<string> {
	// Live check before the transaction: a network call shouldn't hold the run's lock.
	const variationIds = input.lines.map(l => l.variationId)
	let liveSoldOut: Set<string>
	try {
		liveSoldOut = await checkSoldOut(variationIds)
	} catch (err) {
		console.error('live sold-out check failed:', err instanceof Error ? err.message : err)
		throw new OrderError(503, 'availability_unknown', "We couldn't check availability just now. Please try again in a minute.")
	}
	if (liveSoldOut.size) {
		// Keep the menu in step with Square, so the page shows them as sold out from now on.
		await db
			.updateTable('run_menu_items')
			.set({ sold_out: true })
			.where('run_id', '=', input.runId)
			.where('square_variation_id', 'in', [...liveSoldOut])
			.execute()
	}

	for (let attempt = 1; ; attempt++) {
		try {
			const orderId = await db.transaction().execute(async trx => {
				// FOR SHARE: the admin's menu refresh takes FOR UPDATE, so the two can't interleave.
				const run = await trx.selectFrom('delivery_runs').selectAll().where('id', '=', input.runId).forShare().executeTakeFirst()
				if (!run || run.status !== 'open') throw new OrderError(409, 'run_closed', 'Ordering for this run is closed.')
				// The deadline can pass while someone is typing in their details.
				if (run.order_deadline <= now) throw new OrderError(409, 'run_closed', 'Sorry, the order deadline has passed.')

				const stop = await trx.selectFrom('stops').select('id').where('id', '=', input.stopId).where('run_id', '=', run.id).executeTakeFirst()
				if (!stop) throw new OrderError(422, 'unknown_stop', 'Choose one of the pickup stops listed.')

				const menu = new Map(
					(await trx.selectFrom('run_menu_items').selectAll().where('run_id', '=', run.id).where('square_variation_id', 'in', variationIds).execute()).map(
						m => [m.square_variation_id, m],
					),
				)
				const notOnMenu = variationIds.filter(id => !menu.has(id))
				if (notOnMenu.length) {
					throw new OrderError(409, 'not_on_menu', 'Some items are no longer on the menu.', { variationIds: notOnMenu })
				}
				const soldOut = variationIds.filter(id => menu.get(id)!.sold_out || liveSoldOut.has(id))
				if (soldOut.length) {
					const names = soldOut.map(id => menu.get(id)!.item_name)
					throw new OrderError(409, 'sold_out', `Sorry, sold out: ${[...new Set(names)].join(', ')}.`, { variationIds: soldOut })
				}
				const overMax = input.lines.filter(l => {
					const max = menu.get(l.variationId)!.max_qty
					return max !== null && l.qty > max
				})
				if (overMax.length) {
					const m = menu.get(overMax[0]!.variationId)!
					throw new OrderError(422, 'over_max', `You can order up to ${m.max_qty} of ${m.item_name} (${m.variation_name}).`, {
						variationIds: overMax.map(l => l.variationId),
					})
				}

				const estTotal = input.lines.reduce((sum, l) => sum + menu.get(l.variationId)!.est_price_cents * l.qty, 0)
				if (estTotal < run.deposit_cents) {
					throw new OrderError(
						422,
						'under_minimum',
						`The minimum order is $${(run.deposit_cents / 100).toFixed(2)}; this one is about $${(estTotal / 100).toFixed(2)}.`,
					)
				}

				const { id } = await trx
					.insertInto('orders')
					.values({
						short_code: orderNumber(),
						run_id: run.id,
						stop_id: stop.id,
						name: input.name,
						email: input.email,
						phone: input.phone,
						est_total_cents: estTotal,
						deposit_cents: run.deposit_cents,
						idempotency_key: input.idempotencyKey,
					})
					.returning('id')
					.executeTakeFirstOrThrow()
				// What was ordered, as the menu said at order time
				await trx
					.insertInto('order_lines')
					.values(
						input.lines.map(l => {
							const m = menu.get(l.variationId)!
							return {
								order_id: id,
								square_variation_id: l.variationId,
								qty: l.qty,
								item_name: m.item_name,
								variation_name: m.variation_name,
								pricing: m.pricing,
								unit_price_cents: m.unit_price_cents,
								avg_weight_lb: m.avg_weight_lb,
								est_price_cents: m.est_price_cents,
							}
						}),
					)
					.execute()
				return id
			})
			return orderId
		} catch (err) {
			// Two submits with the same key at once: the second uses the first's order (and, charging it
			// with the same order ID, gets the same payment).
			if (isUniqueViolation(err, 'orders_idempotency_key_key')) {
				const order = await db.selectFrom('orders').select('id').where('idempotency_key', '=', input.idempotencyKey).executeTakeFirstOrThrow()
				return order.id
			}
			// An order number already in use (1 in ~900 million per order): pick another.
			if (isUniqueViolation(err, 'orders_short_code_key') && attempt < 5) continue
			throw err
		}
	}
}
