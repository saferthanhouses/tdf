/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// The admin's orders list over HTTP, with orders placed through the real order service.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MenuRow } from '../menu/snapshot.js'
import { createMessageDelivery } from '../notifications/notification.service.js'
import { placeOrder } from '../orders/order.service.js'
import type { ChargeResult } from '../orders/payments.js'
import { addStop, createRun, openRun } from '../runs/run.service.js'
import { useTestDatabase } from '../testing/database.js'
import { createAdminApp } from './app.js'

const db = useTestDatabase()
const now = new Date('2026-12-05T12:00:00Z')
const HOST = 'farm-admin.tailnet.ts.net'
const get = (path: string) =>
	createAdminApp({ db: db(), square: { ok: false, missing: [] }, now: () => now }).request(
		`http://${HOST}${path}`,
		{ headers: { host: HOST } },
	)
const text = async (res: Response) => (await res.text()).replace(/\s+/g, ' ')

const menuRow = (id: string, overrides: Partial<MenuRow>): MenuRow => ({
	squareItemId: `ITEM_${id}`,
	squareVariationId: id,
	itemName: id,
	variationName: 'Regular',
	category: null,
	description: null,
	imageUrls: [],
	pricing: 'fixed',
	unitPriceCents: 3000,
	avgWeightLb: null,
	estPriceCents: 3000,
	maxQty: null,
	soldOut: false,
	sort: 0,
	...overrides,
})

let key = 0
async function place(
	runId: number,
	stopId: number,
	name: string,
	lines: { variationId: string; qty: number }[],
	charge: ChargeResult = { outcome: 'paid', paymentId: `PAY_${key}` },
) {
	return placeOrder(
		db(),
		{
			runId,
			stopId,
			lines,
			name,
			email: `${name.split(' ')[0]!.toLowerCase()}@example.com`,
			phone: '(917) 555-0123',
			idempotencyKey: `admin-orders-${++key}`,
			cardToken: 'cnon:x',
		},
		{ checkSoldOut: async () => new Set(), charge: async () => charge, now },
	)
}

test('the orders list: by stop, with customers, items, totals and message status', async () => {
	const runId = await createRun(db(), {
		name: 'December run',
		orderDeadline: new Date('2026-12-11T00:00:00Z'),
		depositCents: 2500,
	})
	const stop = (name: string, hour: number) =>
		addStop(db(), runId, {
			name,
			address: `${name} park`,
			pickupStart: new Date(Date.UTC(2026, 11, 12, hour)),
			pickupEnd: new Date(Date.UTC(2026, 11, 12, hour + 1)),
		})
	const bushwick = await stop('Bushwick', 15)
	const astoria = await stop('Astoria', 18)
	await openRun(
		db(),
		runId,
		[
			menuRow('Pie', { sort: 0 }),
			menuRow('Lamb', {
				variationName: 'Bone-in',
				pricing: 'per_lb',
				unitPriceCents: 1450,
				avgWeightLb: 4.5,
				estPriceCents: 6525,
				sort: 1,
			}),
		],
		now,
	)

	const pat = await place(runId, bushwick, 'Pat Doe', [{ variationId: 'Pie', qty: 2 }])
	const sam = await place(runId, astoria, 'Sam Roe', [{ variationId: 'Lamb', qty: 1 }])
	await assert.rejects(
		place(runId, bushwick, 'Lee Declined', [{ variationId: 'Pie', qty: 1 }], {
			outcome: 'declined',
			code: 'GENERIC_DECLINE',
			message: 'Declined',
		}),
	)
	// Pat's confirmation is refused by the provider.
	await createMessageDelivery({
		db: db(),
		sendEmail: async m =>
			m.to === 'pat@example.com'
				? { outcome: 'rejected', detail: 'Resend HTTP 422 invalid to address' }
				: { outcome: 'sent', providerId: 'e1' },
		ownerEmail: null,
		now: () => now,
	}).runOnce()

	const run = await text(await get(`/runs/${runId}`))
	assert.ok(run.includes(`href="/runs/${runId}/orders"`) && run.includes('Orders (3)'))

	const res = await get(`/runs/${runId}/orders`)
	assert.equal(res.status, 200)
	const page = await text(res)
	// Totals count confirmed orders only: 2 orders, 3 items, $50 deposits, $60 + ~$65.25
	const totals = '2 orders</strong>, 3 items · deposits $50.00 · estimated $125.25'
	assert.ok(page.includes(totals), page)
	// Stops in route order, each with its orders
	assert.ok(page.indexOf('Bushwick') < page.indexOf('Astoria'))
	for (const expected of [
		`#${pat.orderNumber}`,
		'Pat Doe',
		'mailto:pat@example.com',
		'tel:9175550123',
		'2 × Pie',
		'$60.00',
		`#${sam.orderNumber}`,
		'1 × Lamb (Bone-in)',
		'~$65.25',
		'due ~$40.25',
	]) {
		assert.ok(page.includes(expected), `missing "${expected}"`)
	}
	assert.match(
		page,
		/Confirmation email: FAILED<span class="muted"> \(Resend HTTP 422 invalid to address\)/,
	)
	assert.ok(page.includes('Confirmation email: sent'))
	assert.ok(page.includes('Reminder email: not yet'))
	// The declined attempt is listed separately, not as an order
	assert.ok(
		page.includes("Payments that didn't go through") ||
			page.includes('Payments that didn&#39;t go through'),
	)
	assert.match(page, /#\w{6} <span class="status">failed<\/span>/)
	assert.ok(page.includes('Lee Declined'))
})

test('no orders yet; an unknown run is a 404', async () => {
	const runId = await createRun(db(), {
		name: 'Empty run',
		orderDeadline: new Date('2026-12-11T00:00:00Z'),
		depositCents: 2500,
	})
	const page = await text(await get(`/runs/${runId}/orders`))
	assert.ok(page.includes('No orders yet.') && page.includes('0 orders'))
	assert.ok(!page.includes('go through'))
	assert.equal((await get('/runs/999999/orders')).status, 404)
})

const post = (path: string) =>
	createAdminApp({ db: db(), square: { ok: false, missing: [] }, now: () => now }).request(
		`http://${HOST}${path}`,
		{
			method: 'POST',
			body: new URLSearchParams(),
			headers: { host: HOST, origin: `https://${HOST}` },
		},
	)

test('the pick list page, and closing ordering by hand', async () => {
	const runId = await createRun(db(), {
		name: 'Pick run',
		orderDeadline: new Date('2026-12-11T00:00:00Z'),
		depositCents: 2500,
	})
	const stopId = await addStop(db(), runId, {
		name: 'Bushwick',
		address: 'Maria Hernandez Park',
		instructions: 'By the north gate',
		pickupStart: new Date('2026-12-12T15:00:00Z'),
		pickupEnd: new Date('2026-12-12T17:00:00Z'),
	})
	await openRun(db(), runId, [menuRow('PIE', { itemName: 'Pie' })], now)
	await place(runId, stopId, 'Ana Diaz', [{ variationId: 'PIE', qty: 2 }])

	const runPage = await text(await get(`/runs/${runId}`))
	assert.match(runPage, /href="\/runs\/\d+\/pick-list"/)
	assert.match(runPage, /Close ordering now/)

	const page = await text(await get(`/runs/${runId}/pick-list`))
	assert.match(page, /Pick list: Pick run/)
	assert.match(page, /Ordering closes .* · 1 order, 2 items/)
	assert.match(page, /<strong>2<\/strong><\/td><td>Pie/)
	assert.match(page, /Bushwick <span class="muted">\(1\)<\/span>/)
	assert.match(page, /By the north gate/)
	assert.match(page, /Ana Diaz/)
	assert.match(page, /<strong>\$35\.00<\/strong>/)

	const res = await post(`/runs/${runId}/close`)
	assert.equal(res.status, 303)
	assert.match(res.headers.get('location') ?? '', /notice=Ordering\+closed/)
	const run = await db()
		.selectFrom('delivery_runs')
		.select('status')
		.where('id', '=', runId)
		.executeTakeFirstOrThrow()
	assert.equal(run.status, 'closed')
	assert.doesNotMatch(await text(await get(`/runs/${runId}`)), /Close ordering now/)

	const again = await post(`/runs/${runId}/close`)
	assert.match(again.headers.get('location') ?? '', /error=/)
	assert.equal((await get('/runs/999999/pick-list')).status, 404)
})
