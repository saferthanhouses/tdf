import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp, type OrderingDeps } from '../app.js'
import { orderInput, type PlacedOrder } from './order.dto.js'
import { loadOrderingConfig } from './order.config.js'
import { priceText } from './order.mapper.js'
import { newOrderNumber, OrderError } from './order.service.js'
import { squareSoldOutCheck } from './sold-out.js'

test('ordering is off unless ONLINE_ORDERING_ENABLED=true; on without Square lists what is missing', () => {
	assert.deepEqual(loadOrderingConfig({}), { enabled: false })
	assert.deepEqual(loadOrderingConfig({ ONLINE_ORDERING_ENABLED: 'false' }), { enabled: false })
	assert.deepEqual(
		loadOrderingConfig({ ONLINE_ORDERING_ENABLED: 'true', SQUARE_ACCESS_TOKEN: '' }),
		{
			enabled: true,
			square: {
				missing: ['SQUARE_ACCESS_TOKEN', 'SQUARE_ONLINE_LOCATION_ID', 'SQUARE_APPLICATION_ID'],
			},
		},
	)
	assert.deepEqual(
		loadOrderingConfig({
			ONLINE_ORDERING_ENABLED: 'true',
			SQUARE_ACCESS_TOKEN: 't',
			SQUARE_ENV: 'sandbox',
			SQUARE_ONLINE_LOCATION_ID: 'L',
			SQUARE_APPLICATION_ID: 'sandbox-sq0idb-x',
		}),
		{
			enabled: true,
			square: {
				token: 't',
				environment: 'sandbox',
				locationId: 'L',
				applicationId: 'sandbox-sq0idb-x',
			},
		},
	)
	assert.throws(() => loadOrderingConfig({ ONLINE_ORDERING_ENABLED: 'yes' }), /true or false/)
})

test('live sold-out check: sold out at the Online orders location, expired, deleted or missing', async () => {
	const objects = [
		{
			id: 'A',
			type: 'ITEM_VARIATION',
			item_variation_data: { location_overrides: [{ location_id: 'ONLINE', sold_out: true }] },
		},
		{
			id: 'B',
			type: 'ITEM_VARIATION',
			item_variation_data: { location_overrides: [{ location_id: 'MARKET', sold_out: true }] },
		},
		{
			id: 'C',
			type: 'ITEM_VARIATION',
			item_variation_data: {
				location_overrides: [
					{ location_id: 'ONLINE', sold_out: true, sold_out_valid_until: '2026-12-01T00:00:00Z' },
				],
			},
		},
		{ id: 'D', type: 'ITEM_VARIATION', is_deleted: true, item_variation_data: {} },
		{ id: 'E', type: 'ITEM_VARIATION', item_variation_data: {} },
	]
	const asked: string[][] = []
	const check = squareSoldOutCheck(
		{ batchRetrieve: async ids => (asked.push(ids), objects) },
		'ONLINE',
		() => new Date('2026-12-05T12:00:00Z'),
	)
	assert.deepEqual([...(await check(['A', 'B', 'C', 'D', 'E', 'GONE']))].sort(), ['A', 'D', 'GONE'])
	assert.deepEqual(asked, [['A', 'B', 'C', 'D', 'E', 'GONE']])
})

const valid = {
	runId: 1,
	stopId: 2,
	lines: [{ variationId: 'V1', qty: 2 }],
	name: ' Pat Doe ',
	email: ' Pat@Example.com ',
	phone: '+1 (917) 555-0123',
	idempotencyKey: 'key-12345678',
	cardToken: 'cnon:card-nonce-ok',
}

test('order input: trims, lowercases the email, formats the phone', () => {
	const parsed = orderInput.parse(valid)
	assert.equal(parsed.name, 'Pat Doe')
	assert.equal(parsed.email, 'pat@example.com')
	assert.equal(parsed.phone, '(917) 555-0123')
	assert.equal(orderInput.parse({ ...valid, phone: '917.555.0123' }).phone, '(917) 555-0123')
})

test('order input: rejects bad formats and duplicate or empty lines', () => {
	const issue = (input: object) =>
		orderInput.safeParse({ ...valid, ...input }).error?.issues[0]?.message
	assert.equal(issue({ phone: '555-0123' }), 'Enter a 10-digit US phone number')
	assert.equal(issue({ phone: '(017) 555-0123' }), 'Enter a 10-digit US phone number')
	assert.equal(issue({ email: 'not-an-email' }), 'Enter a valid email address')
	assert.equal(issue({ name: '  ' }), 'Enter your name')
	assert.equal(issue({ lines: [] }), 'Choose at least one item')
	assert.equal(
		issue({
			lines: [
				{ variationId: 'V1', qty: 1 },
				{ variationId: 'V1', qty: 2 },
			],
		}),
		'Each item can only be listed once',
	)
	assert.ok(issue({ lines: [{ variationId: 'V1', qty: 0 }] }))
})

test('order numbers: 6 characters with no lookalikes', () => {
	for (let i = 0; i < 200; i++) assert.match(newOrderNumber(), /^[ABCDEFGHJKMNPQRSTUVWXYZ2-9]{6}$/)
})

test('per-lb prices say they are estimates', () => {
	assert.equal(
		priceText({ pricing: 'fixed', unitPriceCents: 1200, avgWeightLb: null, estPriceCents: 1200 }),
		'$12.00',
	)
	assert.equal(
		priceText({ pricing: 'per_lb', unitPriceCents: 400, avgWeightLb: 4.5, estPriceCents: 1800 }),
		'~$18.00 (about 4.5 lb at $4.00/lb), final price by weight',
	)
})

// Routes, with fake ordering behind them
const base = { subscribe: async () => {}, unsubscribe: async () => true }
const placed = { orderNumber: 'ABC234', status: 'confirmed' } as PlacedOrder
const appWith = (ordering?: Partial<OrderingDeps>) =>
	createApp({
		...base,
		ordering: ordering && {
			enabled: true,
			payments: null,
			menu: async () => ({ run: null }),
			place: async () => placed,
			...ordering,
		},
	})
const postOrder = (app: ReturnType<typeof createApp>, body: unknown) =>
	app.request('/api/orders', {
		method: 'POST',
		body: JSON.stringify(body),
		headers: { 'content-type': 'application/json' },
	})

test('while ordering is off: the menu says so and orders are refused', async () => {
	const app = appWith(undefined)
	assert.deepEqual(await (await app.request('/api/order-menu')).json(), {
		enabled: false,
		run: null,
	})
	const res = await postOrder(app, valid)
	assert.equal(res.status, 503)
	assert.equal(((await res.json()) as { code: string }).code, 'ordering_disabled')
})

test('the menu is never cached', async () => {
	const res = await appWith({}).request('/api/order-menu')
	assert.equal(res.headers.get('cache-control'), 'no-store')
	assert.deepEqual(await res.json(), { enabled: true, payments: null, run: null })
})

test('a valid order is placed (201) with the summary', async () => {
	const res = await postOrder(appWith({}), valid)
	assert.equal(res.status, 201)
	assert.deepEqual(await res.json(), placed)
})

test('invalid input is 422 with the message and the field', async () => {
	const res = await postOrder(appWith({}), { ...valid, email: 'nope' })
	assert.equal(res.status, 422)
	assert.deepEqual(await res.json(), {
		error: 'Enter a valid email address',
		code: 'invalid',
		field: 'email',
	})
})

test('a broken rule comes back with its status, code and the affected items', async () => {
	const app = appWith({
		place: async () => {
			throw new OrderError(409, 'sold_out', 'Sorry, sold out: Eggs.', { variationIds: ['V1'] })
		},
	})
	const res = await postOrder(app, valid)
	assert.equal(res.status, 409)
	assert.deepEqual(await res.json(), {
		error: 'Sorry, sold out: Eggs.',
		code: 'sold_out',
		variationIds: ['V1'],
	})
})
