// Customer ordering's rules: which run /order shows, and placing an order (POST /api/orders) in one
// request: check everything against server-side data (what the page showed may be stale), save the
// order as pending, charge the deposit, then mark it confirmed, or failed if the card was declined.
// Queries live in order.repository.ts, response shapes in order.mapper.ts.
import { randomInt } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import { messagesForOrders, queueOrderConfirmation } from '../notifications/notification.service.js'
import type { OrderInput, OrderMenu, PlacedOrder, RunOrders } from './order.dto.js'
import {
	dollars,
	toOrderLineRows,
	toOrderMenu,
	toPlacedOrder,
	toRunOrders,
} from './order.mapper.js'
import * as repo from './order.repository.js'
import type { Charge } from './payments.js'
import type { SoldOutCheck } from './sold-out.js'
import { subscribe } from '../subscribers/subscriber.service.js'

// Where a farm updates signup came from, when it's ticked on the order form
const ORDER_SIGNUP_SOURCE = '/order'

type Db = Kysely<Database>

const PAYMENT_FAILED_MESSAGE =
	"That payment didn't go through. Please check your card details and try again."
const PAYMENT_UNKNOWN_MESSAGE =
	"We couldn't confirm your payment. Please try again: you won't be charged twice."

// A rule the order broke. 402: the card was declined (fix it and try again); 409: the run or menu
// changed (refresh and look again); 422: fix the input; 503: try again later.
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

// Order numbers people read out at pickup: no 0/O, 1/I/L.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
export const newOrderNumber = () =>
	Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('')

const SHORT_CODE_ATTEMPTS = 5

const isUniqueViolation = (err: unknown, constraint: string) =>
	(err as { code?: string; constraint?: string }).code === '23505' &&
	(err as { constraint?: string }).constraint === constraint

// What /order shows: the earliest open run whose deadline hasn't passed, with its stops and menu.
export async function currentMenu(db: Db, now: Date): Promise<OrderMenu> {
	const run = await repo.findCurrentRun(db, now)
	if (!run) return { run: null }
	const [stops, rows] = await Promise.all([repo.findStops(db, run.id), repo.findMenu(db, run.id)])
	return toOrderMenu(run, stops, rows)
}

// A run's orders for the admin: confirmed ones by stop, payments that didn't go through, totals,
// and where each order's messages got to.
export async function listRunOrders(db: Db, runId: number): Promise<RunOrders> {
	const orders = await repo.findRunOrders(db, runId)
	const ids = orders.map(o => o.id)
	const [lines, messages] = await Promise.all([
		repo.findLinesForOrders(db, runId, ids),
		messagesForOrders(db, ids),
	])
	return toRunOrders(orders, lines, messages)
}

export interface PlaceDeps {
	checkSoldOut: SoldOutCheck
	charge: Charge
	// After an order is confirmed and its messages queued: send them now rather than at the next
	// delivery round
	onConfirmed?: () => void
	now?: Date
	orderNumber?: () => string
}

export async function placeOrder(db: Db, input: OrderInput, deps: PlaceDeps): Promise<PlacedOrder> {
	// A repeat of this attempt (double click, retried request) gets what the first one did.
	const existing = await repo.findOrderByIdempotencyKey(db, input.idempotencyKey)
	if (existing?.status === 'confirmed') return summary(db, existing.id)
	if (existing && existing.status !== 'pending') {
		throw new OrderError(402, 'payment_failed', PAYMENT_FAILED_MESSAGE)
	}
	// Pending: the first attempt got no answer from Square. Charging again with the same order is
	// safe: the order ID is the payment's idempotency key.
	const orderId = existing?.id ?? (await createPendingOrder(db, input, deps))
	const placed = await settle(db, orderId, input.cardToken, deps)
	if (input.updates) await signUpForUpdates(db, input.email)
	return placed
}

// Ticked "Send me farm updates". Never fails the order: it's already paid.
async function signUpForUpdates(db: Db, email: string) {
	try {
		await subscribe(db, { email, source: ORDER_SIGNUP_SOURCE })
	} catch (err) {
		console.error('farm updates signup from an order failed:', err)
	}
}

// Charges the deposit for a pending order, then marks it confirmed (queuing the confirmation
// email and the owner's alert in the same transaction), or failed if the card was declined. With
// no answer from Square it stays pending, for the customer to retry.
async function settle(
	db: Db,
	orderId: string,
	cardToken: string,
	{ charge, onConfirmed, now = new Date() }: PlaceDeps,
) {
	const order = await repo.findOrderForCharge(db, orderId)
	if (order.status === 'confirmed') return summary(db, orderId)

	const result = await charge({
		orderId,
		amountCents: order.deposit_cents,
		sourceId: cardToken,
		note: `Deposit – order #${order.short_code} – ${order.run_name}/${order.stop_name}`,
		email: order.email,
	})
	if (result.outcome === 'paid') {
		await db.transaction().execute(async trx => {
			await repo.markConfirmed(trx, orderId, result.paymentId)
			await queueOrderConfirmation(trx, orderId, now)
		})
		onConfirmed?.()
		return summary(db, orderId)
	}
	if (result.outcome === 'declined') {
		await repo.markFailed(db, orderId)
		throw new OrderError(402, 'payment_failed', result.message, { cardCode: result.code })
	}
	console.error(
		`deposit for order ${order.short_code} has no answer from Square (${result.detail}); left pending`,
	)
	throw new OrderError(503, 'payment_unknown', PAYMENT_UNKNOWN_MESSAGE)
}

// Checks the order and saves it as pending. Returns its ID.
async function createPendingOrder(
	db: Db,
	input: OrderInput,
	{ checkSoldOut, now = new Date(), orderNumber = newOrderNumber }: PlaceDeps,
): Promise<string> {
	// Live check before the transaction: a network call shouldn't hold the run's lock.
	const liveSoldOut = await liveSoldOutCheck(db, input, checkSoldOut)

	for (let attempt = 1; ; attempt++) {
		try {
			return await db
				.transaction()
				.execute(trx => saveOrder(trx, input, liveSoldOut, now, orderNumber()))
		} catch (err) {
			// Two submits with the same key at once: the second uses the first's order (and, charging
			// it with the same order ID, gets the same payment).
			if (isUniqueViolation(err, 'orders_idempotency_key_key')) {
				return (await repo.findOrderByIdempotencyKey(db, input.idempotencyKey))!.id
			}
			// An order number already in use (1 in ~900 million per order): pick another.
			if (isUniqueViolation(err, 'orders_short_code_key') && attempt < SHORT_CODE_ATTEMPTS) continue
			throw err
		}
	}
}

const summary = async (db: Db, orderId: string) =>
	toPlacedOrder(await repo.findOrderWithLines(db, orderId))

// Asks Square which of the ordered items are sold out right now.
async function liveSoldOutCheck(db: Db, input: OrderInput, checkSoldOut: SoldOutCheck) {
	let soldOut: Set<string>
	try {
		soldOut = await checkSoldOut(input.lines.map(l => l.variationId))
	} catch (err) {
		console.error('live sold-out check failed:', err instanceof Error ? err.message : err)
		throw new OrderError(
			503,
			'availability_unknown',
			"We couldn't check availability just now. Please try again in a minute.",
		)
	}
	// Keep the menu in step with Square, so the page shows them as sold out from now on.
	if (soldOut.size) await repo.markSoldOut(db, input.runId, [...soldOut])
	return soldOut
}

// Checks the order against the run and its menu, under the run's lock, and saves it.
async function saveOrder(
	trx: Db,
	input: OrderInput,
	liveSoldOut: Set<string>,
	now: Date,
	shortCode: string,
) {
	const run = await repo.lockRunForOrder(trx, input.runId)
	if (!run || run.status !== 'open')
		throw new OrderError(409, 'run_closed', 'Ordering for this run is closed.')
	// The deadline can pass while someone is typing in their details.
	if (run.order_deadline <= now)
		throw new OrderError(409, 'run_closed', 'Sorry, the order deadline has passed.')

	const stop = await repo.findStopInRun(trx, input.stopId, run.id)
	if (!stop) throw new OrderError(422, 'unknown_stop', 'Choose one of the pickup stops listed.')

	const variationIds = input.lines.map(l => l.variationId)
	const menu = new Map(
		(await repo.findMenuItems(trx, run.id, variationIds)).map(m => [m.square_variation_id, m]),
	)

	const notOnMenu = variationIds.filter(id => !menu.has(id))
	if (notOnMenu.length)
		throw new OrderError(409, 'not_on_menu', 'Some items are no longer on the menu.', {
			variationIds: notOnMenu,
		})

	const soldOut = variationIds.filter(id => menu.get(id)!.sold_out || liveSoldOut.has(id))
	if (soldOut.length) {
		const names = [...new Set(soldOut.map(id => menu.get(id)!.item_name))]
		throw new OrderError(409, 'sold_out', `Sorry, sold out: ${names.join(', ')}.`, {
			variationIds: soldOut,
		})
	}

	const overMax = input.lines.filter(l => {
		const max = menu.get(l.variationId)!.max_qty
		return max !== null && l.qty > max
	})
	if (overMax.length) {
		const m = menu.get(overMax[0]!.variationId)!
		throw new OrderError(
			422,
			'over_max',
			`You can order up to ${m.max_qty} of ${m.item_name} (${m.variation_name}).`,
			{
				variationIds: overMax.map(l => l.variationId),
			},
		)
	}

	// The deposit is also the minimum order.
	const estTotal = input.lines.reduce(
		(sum, l) => sum + menu.get(l.variationId)!.est_price_cents * l.qty,
		0,
	)
	if (estTotal < run.deposit_cents) {
		throw new OrderError(
			422,
			'under_minimum',
			`The minimum order is ${dollars(run.deposit_cents)}; this one is about ${dollars(estTotal)}.`,
		)
	}

	return repo.insertOrder(
		trx,
		{
			short_code: shortCode,
			run_id: run.id,
			stop_id: stop.id,
			name: input.name,
			email: input.email,
			phone: input.phone,
			est_total_cents: estTotal,
			deposit_cents: run.deposit_cents,
			idempotency_key: input.idempotencyKey,
		},
		toOrderLineRows(input.lines, menu),
	)
}
