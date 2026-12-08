import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { addStop, createRun, openRun, updateStop } from '../runs/run.service.js'
import type { MenuRow } from '../menu/snapshot.js'
import { useTestDatabase } from '../testing/database.js'
import type { OrderInput } from './order.dto.js'
import { currentMenu, OrderError, placeOrder } from './order.service.js'
import type { Charge, ChargeRequest, ChargeResult } from './payments.js'

const db = useTestDatabase()
const now = new Date('2026-12-05T12:00:00Z')
const day = (d: number, hourUtc = 23) => new Date(Date.UTC(2026, 11, d, hourUtc))

const row = (id: string, overrides: Partial<MenuRow> = {}): MenuRow => ({
	squareItemId: `ITEM_${id}`,
	squareVariationId: id,
	itemName: `Item ${id}`,
	variationName: 'Regular',
	category: null,
	description: null,
	imageUrls: [],
	pricing: 'fixed',
	unitPriceCents: 1500,
	avgWeightLb: null,
	estPriceCents: 1500,
	maxQty: null,
	soldOut: false,
	sort: 0,
	...overrides,
})
const MENU = [
	row('PIE', { maxQty: 4, category: 'Farm Kitchen', sort: 0 }),
	row('LAMB', {
		pricing: 'per_lb',
		unitPriceCents: 1450,
		avgWeightLb: 4.5,
		estPriceCents: 6525,
		category: 'Meat',
		sort: 1,
	}),
	row('EGGS', { estPriceCents: 900, unitPriceCents: 900, soldOut: true, sort: 2 }),
]

// Each test starts with no open runs, so "which run shows" is predictable.
beforeEach(async () => {
	await db()
		.updateTable('delivery_runs')
		.set({ status: 'done' })
		.where('status', '=', 'open')
		.execute()
})

async function openRunWith(deadline: Date, rows = MENU, name = 'Run') {
	const runId = await createRun(db(), { name, orderDeadline: deadline, depositCents: 2500 })
	// Pickup two days after ordering closes (Dec 12, 10am New York for a Dec 10 deadline)
	const pickupDay = deadline.getUTCDate() + 2
	const stopId = await addStop(db(), runId, {
		name: 'Bushwick',
		address: 'Maria Hernandez Park',
		pickupStart: day(pickupDay, 15),
		pickupEnd: day(pickupDay, 17),
	})
	await openRun(db(), runId, rows, now)
	return { runId, stopId }
}

let key = 0
const input = (
	runId: number,
	stopId: number,
	lines: OrderInput['lines'],
	extra: Partial<OrderInput> = {},
): OrderInput => ({
	runId,
	stopId,
	lines,
	name: 'Pat Doe',
	email: 'pat@example.com',
	phone: '(917) 555-0123',
	idempotencyKey: `test-key-${++key}`,
	cardToken: 'cnon:card-nonce-ok',
	...extra,
})
const noneSoldOut = async () => new Set<string>()
// Fake Square payments. Records every charge, so tests can see what was sent and how often.
const charges: ChargeRequest[] = []
const chargeWith =
	(...results: ChargeResult[]): Charge =>
	async request => {
		charges.push(request)
		return results.length > 1 ? results.shift()! : results[0]!
	}
const paid = chargeWith({ outcome: 'paid', paymentId: 'PAYMENT_1' })
const orderError = async (promise: Promise<unknown>) => {
	const err = await promise.then(
		() => assert.fail('expected the order to be refused'),
		(e: unknown) => e,
	)
	assert.ok(err instanceof OrderError, String(err))
	return err
}
const ordersFor = (runId: number) =>
	db().selectFrom('orders').selectAll().where('run_id', '=', runId).execute()

// Which run the customer sees

test("a stop's instructions are on the menu and in the placed order", async () => {
	const { runId, stopId } = await openRunWith(day(10))
	await updateStop(db(), runId, stopId, {
		name: 'Bushwick',
		address: 'Maria Hernandez Park',
		instructions: 'By the north gate',
		pickupStart: day(12, 15),
		pickupEnd: day(12, 17),
	})
	const { run } = await currentMenu(db(), now)
	assert.equal(run?.stops[0]?.instructions, 'By the north gate')
	const placed = await placeOrder(
		db(),
		{
			runId,
			stopId,
			lines: [{ variationId: 'PIE', qty: 2 }],
			name: 'Pat Doe',
			email: 'pat@example.com',
			phone: '(917) 555-0123',
			idempotencyKey: 'instructions-key-1',
			cardToken: 'cnon:x',
		},
		{
			checkSoldOut: async () => new Set(),
			charge: async () => ({ outcome: 'paid', paymentId: 'P' }),
			now,
		},
	)
	assert.equal(placed.stop.instructions, 'By the north gate')
})

test('no open run: nothing to show', async () => {
	assert.deepEqual(await currentMenu(db(), now), { run: null })
})

test('one open run: stops and menu, grouped by item, with categories and display text', async () => {
	const { runId } = await openRunWith(day(10))
	const { run } = await currentMenu(db(), now)
	assert.equal(run?.id, runId)
	assert.equal(run?.deadlineText, 'Thu, Dec 10, 6:00 PM')
	assert.equal(run?.depositCents, 2500)
	assert.deepEqual(
		run?.stops.map(s => [s.name, s.windowText, s.instructions]),
		[['Bushwick', 'Sat, Dec 12, 10:00 AM – 12:00 PM', null]],
	)
	assert.deepEqual(
		run?.items.map(i => [
			i.name,
			i.category,
			i.variations.map(v => [v.id, v.priceText, v.maxQty, v.soldOut]),
		]),
		[
			['Item PIE', 'Farm Kitchen', [['PIE', '$15.00', 4, false]]],
			[
				'Item LAMB',
				'Meat',
				[['LAMB', '~$65.25 (about 4.5 lb at $14.50/lb), final price by weight', null, false]],
			],
			['Item EGGS', null, [['EGGS', '$9.00', null, true]]],
		],
	)
})

test('two open runs: the one with the earliest deadline', async () => {
	await openRunWith(day(20), MENU, 'Later')
	const { runId } = await openRunWith(day(10), MENU, 'Sooner')
	assert.equal((await currentMenu(db(), now)).run?.id, runId)
})

test('an open run whose deadline has passed is not shown', async () => {
	await openRunWith(day(10))
	assert.deepEqual(await currentMenu(db(), day(11)), { run: null })
})

// Placing an order

test('a valid order is paid, confirmed, and has its lines copied from the menu', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const placed = await placeOrder(
		db(),
		input(runId, stopId, [
			{ variationId: 'PIE', qty: 2 },
			{ variationId: 'LAMB', qty: 1 },
		]),
		{
			charge: paid,
			checkSoldOut: noneSoldOut,
			now,
			orderNumber: () => 'ABC234',
		},
	)
	assert.equal(placed.orderNumber, 'ABC234')
	assert.equal(placed.status, 'confirmed')
	assert.equal(placed.estTotalCents, 2 * 1500 + 6525)
	assert.equal(placed.depositCents, 2500)
	assert.equal(placed.balanceCents, 9525 - 2500)
	assert.equal(placed.stop.windowText, 'Sat, Dec 12, 10:00 AM – 12:00 PM')
	assert.deepEqual(
		placed.lines.map(l => [l.variationId, l.qty, l.pricing, l.estPriceCents, l.lineTotalCents]),
		[
			['PIE', 2, 'fixed', 1500, 3000],
			['LAMB', 1, 'per_lb', 6525, 6525],
		],
	)
	const [order] = await ordersFor(runId)
	assert.deepEqual(
		[order?.status, order?.name, order?.email, order?.phone],
		['confirmed', 'Pat Doe', 'pat@example.com', '(917) 555-0123'],
	)
})

test('the deadline passing during checkout refuses the order', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const err = await orderError(
		placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 2 }]), {
			charge: paid,
			checkSoldOut: noneSoldOut,
			now: day(10, 23),
		}),
	)
	assert.equal(err.status, 409)
	assert.match(err.message, /deadline has passed/)
	assert.equal((await ordersFor(runId)).length, 0)
})

test('a stop from another run is refused', async () => {
	const { runId } = await openRunWith(day(10))
	const other = await openRunWith(day(20), MENU, 'Other')
	const err = await orderError(
		placeOrder(db(), input(runId, other.stopId, [{ variationId: 'PIE', qty: 2 }]), {
			charge: paid,
			checkSoldOut: noneSoldOut,
			now,
		}),
	)
	assert.equal(err.code, 'unknown_stop')
})

test('a sold-out item (in the menu) is refused, naming it', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const err = await orderError(
		placeOrder(
			db(),
			input(runId, stopId, [
				{ variationId: 'PIE', qty: 2 },
				{ variationId: 'EGGS', qty: 1 },
			]),
			{ charge: paid, checkSoldOut: noneSoldOut, now },
		),
	)
	assert.equal(err.code, 'sold_out')
	assert.deepEqual(err.details, { variationIds: ['EGGS'] })
	assert.match(err.message, /Item EGGS/)
})

test('sold out live in Square is refused, and the menu is updated to match', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const err = await orderError(
		placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 2 }]), {
			charge: paid,
			checkSoldOut: async () => new Set(['PIE']),
			now,
		}),
	)
	assert.equal(err.code, 'sold_out')
	const pie = (await currentMenu(db(), now)).run?.items[0]?.variations[0]
	assert.equal(pie?.soldOut, true)
})

test('if Square cannot be reached, the order is refused with a retry message', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const err = await orderError(
		placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 2 }]), {
			charge: paid,
			checkSoldOut: async () => {
				throw new Error('HTTP 503')
			},
			now,
		}),
	)
	assert.equal(err.status, 503)
	assert.equal((await ordersFor(runId)).length, 0)
})

test('over max_qty is refused', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const err = await orderError(
		placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 5 }]), {
			charge: paid,
			checkSoldOut: noneSoldOut,
			now,
		}),
	)
	assert.equal(err.code, 'over_max')
	assert.match(err.message, /up to 4 of Item PIE/)
})

test('under the minimum (the deposit) is refused', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const err = await orderError(
		placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 1 }]), {
			charge: paid,
			checkSoldOut: noneSoldOut,
			now,
		}),
	)
	assert.equal(err.code, 'under_minimum')
	assert.match(err.message, /minimum order is \$25\.00; this one is about \$15\.00/)
})

test('an item not in the run menu is refused', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const err = await orderError(
		placeOrder(
			db(),
			input(runId, stopId, [
				{ variationId: 'PIE', qty: 2 },
				{ variationId: 'NOT_ON_MENU', qty: 1 },
			]),
			{ charge: paid, checkSoldOut: noneSoldOut, now },
		),
	)
	assert.equal(err.code, 'not_on_menu')
	assert.deepEqual(err.details, { variationIds: ['NOT_ON_MENU'] })
})

test('a run that is not open (or no such run) is refused', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	await db()
		.updateTable('delivery_runs')
		.set({ status: 'closed' })
		.where('id', '=', runId)
		.execute()
	assert.equal(
		(
			await orderError(
				placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 2 }]), {
					charge: paid,
					checkSoldOut: noneSoldOut,
					now,
				}),
			)
		).code,
		'run_closed',
	)
	assert.equal(
		(
			await orderError(
				placeOrder(db(), input(999999, stopId, [{ variationId: 'PIE', qty: 2 }]), {
					charge: paid,
					checkSoldOut: noneSoldOut,
					now,
				}),
			)
		).code,
		'run_closed',
	)
})

test('a repeated submit with the same key returns the same order, once', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const order = input(runId, stopId, [{ variationId: 'PIE', qty: 2 }])
	const first = await placeOrder(db(), order, { charge: paid, checkSoldOut: noneSoldOut, now })
	// Even after the deadline: it was already placed
	const again = await placeOrder(db(), order, {
		charge: paid,
		checkSoldOut: noneSoldOut,
		now: day(11),
	})
	assert.equal(again.orderNumber, first.orderNumber)
	assert.equal((await ordersFor(runId)).length, 1)
})

test('two submits with the same key at the same moment still make one order', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const order = input(runId, stopId, [{ variationId: 'PIE', qty: 2 }])
	const [a, b] = await Promise.all([
		placeOrder(db(), order, { charge: paid, checkSoldOut: noneSoldOut, now }),
		placeOrder(db(), order, { charge: paid, checkSoldOut: noneSoldOut, now }),
	])
	assert.equal(a.orderNumber, b.orderNumber)
	assert.equal((await ordersFor(runId)).length, 1)
})

test('a clashing order number is replaced with a new one', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const codes = ['SAME22', 'SAME22', 'OTHR33']
	await placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 2 }]), {
		charge: paid,
		checkSoldOut: noneSoldOut,
		now,
		orderNumber: () => codes.shift()!,
	})
	const second = await placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 2 }]), {
		charge: paid,
		checkSoldOut: noneSoldOut,
		now,
		orderNumber: () => codes.shift()!,
	})
	assert.equal(second.orderNumber, 'OTHR33')
})

test("the first order freezes the run's menu", async () => {
	const { runId, stopId } = await openRunWith(day(10))
	await placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 2 }]), {
		charge: paid,
		checkSoldOut: noneSoldOut,
		now,
	})
	await assert.rejects(openRun(db(), runId, [row('NEW')], now), /already has orders/)
})

// The deposit

test('the deposit is charged once: the run deposit, keyed and referenced by the order, with the note', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	charges.length = 0
	await placeOrder(
		db(),
		input(runId, stopId, [{ variationId: 'PIE', qty: 2 }], {
			cardToken: 'cnon:token-1',
			email: 'pat@example.com',
		}),
		{
			charge: paid,
			checkSoldOut: noneSoldOut,
			now,
			orderNumber: () => 'DEP234',
		},
	)
	const [order] = await ordersFor(runId)
	assert.deepEqual(charges, [
		{
			orderId: order!.id,
			amountCents: 2500,
			sourceId: 'cnon:token-1',
			note: 'Deposit – order #DEP234 – Run/Bushwick',
			email: 'pat@example.com',
		},
	])
	assert.equal(order?.square_payment_id, 'PAYMENT_1')
})

test('a declined card: the order is failed and the customer sees why', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const declined = chargeWith({
		outcome: 'declined',
		code: 'CVV_FAILURE',
		message: "The security code (CVV) didn't match.",
	})
	const err = await orderError(
		placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 2 }]), {
			charge: declined,
			checkSoldOut: noneSoldOut,
			now,
		}),
	)
	assert.equal(err.status, 402)
	assert.equal(err.code, 'payment_failed')
	assert.match(err.message, /CVV/)
	assert.deepEqual(err.details, { cardCode: 'CVV_FAILURE' })
	const [order] = await ordersFor(runId)
	assert.deepEqual([order?.status, order?.square_payment_id], ['failed', null])
})

test('after a decline, the same attempt again is refused; a new attempt can succeed', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const first = input(runId, stopId, [{ variationId: 'PIE', qty: 2 }])
	const declined = chargeWith({
		outcome: 'declined',
		code: 'GENERIC_DECLINE',
		message: 'Declined.',
	})
	await orderError(placeOrder(db(), first, { charge: declined, checkSoldOut: noneSoldOut, now }))
	charges.length = 0
	assert.equal(
		(await orderError(placeOrder(db(), first, { charge: paid, checkSoldOut: noneSoldOut, now })))
			.code,
		'payment_failed',
	)
	assert.equal(charges.length, 0)

	const retry = await placeOrder(
		db(),
		{ ...first, idempotencyKey: 'a-new-attempt-key', cardToken: 'cnon:another-card' },
		{ charge: paid, checkSoldOut: noneSoldOut, now },
	)
	assert.equal(retry.status, 'confirmed')
	assert.deepEqual((await ordersFor(runId)).map(o => o.status).sort(), ['confirmed', 'failed'])
})

test('no answer from Square: the order stays pending; retrying the attempt charges the same order and confirms it', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const attempt = input(runId, stopId, [{ variationId: 'PIE', qty: 2 }])
	charges.length = 0
	const flaky = chargeWith(
		{ outcome: 'unknown', detail: 'HTTP 502' },
		{ outcome: 'paid', paymentId: 'PAYMENT_2' },
	)
	const err = await orderError(
		placeOrder(db(), attempt, { charge: flaky, checkSoldOut: noneSoldOut, now }),
	)
	assert.equal(err.status, 503)
	assert.equal(err.code, 'payment_unknown')
	assert.equal((await ordersFor(runId))[0]?.status, 'pending')

	// Even after the deadline: the order exists, it only needs paying
	const placed = await placeOrder(db(), attempt, {
		charge: flaky,
		checkSoldOut: noneSoldOut,
		now: day(11),
	})
	assert.equal(placed.status, 'confirmed')
	const orders = await ordersFor(runId)
	assert.equal(orders.length, 1)
	assert.equal(orders[0]?.square_payment_id, 'PAYMENT_2')
	// Both charges used the order's ID as the idempotency key, so Square can't charge twice
	assert.deepEqual(
		charges.map(c => c.orderId),
		[orders[0]!.id, orders[0]!.id],
	)
})

test('a confirmed order resubmitted is returned without charging again', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	const attempt = input(runId, stopId, [{ variationId: 'PIE', qty: 2 }])
	await placeOrder(db(), attempt, { charge: paid, checkSoldOut: noneSoldOut, now })
	charges.length = 0
	assert.equal(
		(await placeOrder(db(), attempt, { charge: paid, checkSoldOut: noneSoldOut, now })).status,
		'confirmed',
	)
	assert.equal(charges.length, 0)
})

test('an order refused before payment never reaches Square', async () => {
	const { runId, stopId } = await openRunWith(day(10))
	charges.length = 0
	await orderError(
		placeOrder(db(), input(runId, stopId, [{ variationId: 'PIE', qty: 1 }]), {
			charge: paid,
			checkSoldOut: noneSoldOut,
			now,
		}),
	)
	await orderError(
		placeOrder(db(), input(runId, stopId, [{ variationId: 'EGGS', qty: 3 }]), {
			charge: paid,
			checkSoldOut: noneSoldOut,
			now,
		}),
	)
	assert.equal(charges.length, 0)
	assert.equal((await ordersFor(runId)).length, 0)
})
