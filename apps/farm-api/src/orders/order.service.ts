// Customer ordering's rules: which run /order shows, and placing an order (POST /api/orders).
// Everything is checked against server-side data: what the page showed may be stale. Payment comes
// later (step 3): for now an order is saved as pending. Queries live in order.repository.ts, response
// shapes in order.mapper.ts.
import { randomInt } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import type { OrderInput, OrderMenu, PlacedOrder } from './order.dto.js'
import { dollars, toOrderLineRows, toOrderMenu, toPlacedOrder } from './order.mapper.js'
import * as repo from './order.repository.js'
import type { SoldOutCheck } from './sold-out.js'

type Db = Kysely<Database>

// A rule the order broke. 409: the run or menu changed (refresh and look again); 422: fix the input;
// 503: try again later.
export class OrderError extends Error {
	constructor(
		readonly status: 409 | 422 | 503,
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

export interface PlaceDeps {
	checkSoldOut: SoldOutCheck
	now?: Date
	orderNumber?: () => string
}

export async function placeOrder(
	db: Db,
	input: OrderInput,
	{ checkSoldOut, now = new Date(), orderNumber = newOrderNumber }: PlaceDeps,
): Promise<PlacedOrder> {
	// A repeated submit (double click, retried request) gets the order it already placed.
	const existingId = await repo.findOrderIdByIdempotencyKey(db, input.idempotencyKey)
	if (existingId) return summary(db, existingId)

	// Live check before the transaction: a network call shouldn't hold the run's lock.
	const liveSoldOut = await liveSoldOutCheck(db, input, checkSoldOut)

	for (let attempt = 1; ; attempt++) {
		try {
			const orderId = await db
				.transaction()
				.execute(trx => saveOrder(trx, input, liveSoldOut, now, orderNumber()))
			return summary(db, orderId)
		} catch (err) {
			// Two submits with the same key at once: the second finds the first's order.
			if (isUniqueViolation(err, 'orders_idempotency_key_key')) {
				return summary(db, (await repo.findOrderIdByIdempotencyKey(db, input.idempotencyKey))!)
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
