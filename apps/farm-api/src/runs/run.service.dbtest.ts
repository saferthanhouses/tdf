import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
	addStop,
	createRun,
	deleteStop,
	getRun,
	listRuns,
	moveStop,
	openRun,
	RunError,
	updateRun,
	updateStop,
} from './run.service.js'
import type { MenuRow } from '../menu/snapshot.js'
import { useTestDatabase } from '../testing/database.js'

const db = useTestDatabase()
const now = new Date('2026-12-05T12:00:00Z')
const deadline = new Date('2026-12-10T23:00:00Z')
const window = (day: number) => ({
	pickupStart: new Date(`2026-12-${day}T15:00:00Z`),
	pickupEnd: new Date(`2026-12-${day}T17:00:00Z`),
})
const row = (id: string, overrides: Partial<MenuRow> = {}): MenuRow => ({
	squareItemId: `ITEM_${id}`,
	squareVariationId: id,
	itemName: `Item ${id}`,
	variationName: 'Regular',
	description: null,
	imageUrls: ['https://img.example/a.jpg'],
	pricing: 'fixed',
	unitPriceCents: 1200,
	avgWeightLb: null,
	estPriceCents: 1200,
	maxQty: null,
	soldOut: false,
	sort: 0,
	...overrides,
})

async function draftWithStop(name = 'Run') {
	const runId = await createRun(db(), { name, orderDeadline: deadline, depositCents: 2500 })
	await addStop(db(), runId, { name: 'Brooklyn', address: '1 Main St', ...window(12) })
	return runId
}

async function addOrder(runId: number) {
	const run = await getRun(db(), runId)
	await db()
		.insertInto('orders')
		.values({
			short_code: `T${runId}${Math.floor(Math.random() * 1e5)}`.slice(0, 8),
			run_id: runId,
			stop_id: run!.stops[0]!.id,
			name: 'Test Customer',
			email: 'customer@example.com',
			phone: '555-0100',
			est_total_cents: 3000,
			deposit_cents: 2500,
		})
		.execute()
}

test('a new run is a draft with the details given; names are trimmed', async () => {
	const runId = await createRun(db(), {
		name: '  January run ',
		orderDeadline: deadline,
		depositCents: 2500,
	})
	const run = await getRun(db(), runId)
	assert.equal(run?.name, 'January run')
	assert.equal(run?.status, 'draft')
	assert.equal(run?.order_deadline.toISOString(), deadline.toISOString())
	assert.equal(run?.deposit_cents, 2500)
})

test('a run needs a name and a positive deposit', async () => {
	await assert.rejects(
		createRun(db(), { name: ' ', orderDeadline: deadline, depositCents: 2500 }),
		RunError,
	)
	await assert.rejects(
		createRun(db(), { name: 'Run', orderDeadline: deadline, depositCents: 0 }),
		RunError,
	)
})

test('stops: added in order, edited, reordered and deleted', async () => {
	const runId = await createRun(db(), {
		name: 'Stops',
		orderDeadline: deadline,
		depositCents: 2500,
	})
	const a = await addStop(db(), runId, { name: 'A', address: '1 A St', ...window(12) })
	const b = await addStop(db(), runId, { name: 'B', address: '2 B St', ...window(12) })
	const c = await addStop(db(), runId, { name: 'C', address: '3 C St', ...window(13) })
	const names = async () => (await getRun(db(), runId))!.stops.map(s => s.name)
	assert.deepEqual(await names(), ['A', 'B', 'C'])

	await moveStop(db(), runId, c, 'up')
	assert.deepEqual(await names(), ['A', 'C', 'B'])
	await moveStop(db(), runId, a, 'up') // already first: no change
	assert.deepEqual(await names(), ['A', 'C', 'B'])

	await updateStop(db(), runId, b, { name: 'B2', address: '22 B St', ...window(14) })
	await deleteStop(db(), runId, a)
	assert.deepEqual(await names(), ['C', 'B2'])
})

test("a stop's pickup window must end after it starts", async () => {
	const runId = await createRun(db(), {
		name: 'Window',
		orderDeadline: deadline,
		depositCents: 2500,
	})
	const { pickupStart } = window(12)
	await assert.rejects(
		addStop(db(), runId, { name: 'A', address: '1 A St', pickupStart, pickupEnd: pickupStart }),
		/end after/,
	)
})

test("a stop can't be edited through another run", async () => {
	const runA = await draftWithStop('A')
	const runB = await draftWithStop('B')
	const stopOfA = (await getRun(db(), runA))!.stops[0]!.id
	await assert.rejects(deleteStop(db(), runB, stopOfA), /no such stop/)
})

test('opening writes the snapshot and makes the run open', async () => {
	const runId = await draftWithStop()
	await openRun(
		db(),
		runId,
		[
			row('V1', { sort: 0 }),
			row('V2', {
				pricing: 'per_lb',
				unitPriceCents: 1450,
				avgWeightLb: 4.5,
				estPriceCents: 6525,
				maxQty: 3,
				sort: 1,
			}),
		],
		now,
	)
	const run = await getRun(db(), runId)
	assert.equal(run?.status, 'open')
	assert.equal(run?.opened_at?.toISOString(), now.toISOString())
	assert.deepEqual(
		run?.menu.map(m => [
			m.square_variation_id,
			m.pricing,
			m.avg_weight_lb,
			m.est_price_cents,
			m.max_qty,
			m.image_urls,
		]),
		[
			['V1', 'fixed', null, 1200, null, ['https://img.example/a.jpg']],
			['V2', 'per_lb', 4.5, 6525, 3, ['https://img.example/a.jpg']],
		],
	)
})

test('opening needs a future deadline, a stop and at least one item', async () => {
	const noStop = await createRun(db(), {
		name: 'No stop',
		orderDeadline: deadline,
		depositCents: 2500,
	})
	await assert.rejects(openRun(db(), noStop, [row('V1')], now), /at least one stop/)

	const runId = await draftWithStop()
	await assert.rejects(openRun(db(), runId, [], now), /Nothing is available/)
	await assert.rejects(
		openRun(db(), runId, [row('V1')], new Date('2026-12-11T00:00:00Z')),
		/deadline has passed/,
	)
	assert.equal((await getRun(db(), runId))?.status, 'draft')
})

test('an open run can be refreshed until its first order, then the menu is frozen', async () => {
	const runId = await draftWithStop()
	await openRun(db(), runId, [row('V1')], now)
	await openRun(db(), runId, [row('V1'), row('V2', { sort: 1 })], new Date('2026-12-06T12:00:00Z'))
	const refreshed = await getRun(db(), runId)
	assert.deepEqual(
		refreshed?.menu.map(m => m.square_variation_id),
		['V1', 'V2'],
	)
	assert.equal(refreshed?.opened_at?.toISOString(), now.toISOString()) // first opening kept

	await addOrder(runId)
	await assert.rejects(openRun(db(), runId, [row('V3')], now), /already has orders/)
	assert.deepEqual(
		(await getRun(db(), runId))?.menu.map(m => m.square_variation_id),
		['V1', 'V2'],
	)
})

test('only draft runs and their stops can be edited', async () => {
	const runId = await draftWithStop()
	await openRun(db(), runId, [row('V1')], now)
	const stopId = (await getRun(db(), runId))!.stops[0]!.id
	await assert.rejects(
		updateRun(db(), runId, { name: 'X', orderDeadline: deadline, depositCents: 100 }),
		/only draft runs/,
	)
	await assert.rejects(
		addStop(db(), runId, { name: 'X', address: 'Y', ...window(12) }),
		/only draft runs/,
	)
	await assert.rejects(deleteStop(db(), runId, stopId), /only draft runs/)
})

test('closed or done runs never change menu', async () => {
	const runId = await draftWithStop()
	await db()
		.updateTable('delivery_runs')
		.set({ status: 'closed' })
		.where('id', '=', runId)
		.execute()
	await assert.rejects(openRun(db(), runId, [row('V1')], now), /closed/)
})

test('the database rejects a per-lb row without an average weight', async () => {
	const runId = await draftWithStop()
	await assert.rejects(
		openRun(db(), runId, [row('V1', { pricing: 'per_lb', avgWeightLb: null })], now),
		/run_menu_items_weight/,
	)
})

test('the list shows counts as numbers', async () => {
	const runId = await draftWithStop('Counted')
	await openRun(db(), runId, [row('V1'), row('V2', { sort: 1 })], now)
	await addOrder(runId)
	const listed = (await listRuns(db())).find(r => r.id === runId)
	assert.deepEqual([listed?.stop_count, listed?.item_count, listed?.order_count], [1, 2, 1])
})
