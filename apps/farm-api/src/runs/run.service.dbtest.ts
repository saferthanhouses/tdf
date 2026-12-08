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
	category: null,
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

test('stop instructions: optional, trimmed, and cleared when blank', async () => {
	const runId = await createRun(db(), {
		name: 'Notes',
		orderDeadline: deadline,
		depositCents: 2500,
	})
	const stop = { name: 'A', address: '1 A St', ...window(12) }
	const id = await addStop(db(), runId, { ...stop, instructions: '  North gate\nWhite van  ' })
	const instructions = async () => (await getRun(db(), runId))!.stops[0]!.instructions
	assert.equal(await instructions(), 'North gate\nWhite van')
	await updateStop(db(), runId, id, { ...stop, instructions: '   ' })
	assert.equal(await instructions(), null)
	await assert.rejects(
		updateStop(db(), runId, id, { ...stop, instructions: 'x'.repeat(1001) }),
		/under 1000 characters/,
	)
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

test('an open run: its name, deadline and stops can change; the deposit until the first order', async () => {
	const runId = await draftWithStop()
	await openRun(db(), runId, [row('V1')], now)
	const stopId = (await getRun(db(), runId))!.stops[0]!.id
	const later = new Date('2026-12-11T03:00:00Z')

	await updateRun(db(), runId, { name: 'Renamed', orderDeadline: later, depositCents: 3000 }, now)
	await updateStop(db(), runId, stopId, { name: 'Bushwick', address: '2 Main St', ...window(13) })
	const added = await addStop(db(), runId, { name: 'Astoria', address: '3 Main St', ...window(14) })
	await moveStop(db(), runId, added, 'up')
	let run = (await getRun(db(), runId))!
	assert.deepEqual(
		[run.name, run.order_deadline.toISOString(), run.deposit_cents],
		['Renamed', later.toISOString(), 3000],
	)
	assert.deepEqual(
		run.stops.map(s => [s.name, s.address]),
		[
			['Astoria', '3 Main St'],
			['Bushwick', '2 Main St'],
		],
	)
	assert.equal(run.status, 'open')

	// With an order: the deposit stays, and its stop can't be deleted; other changes still go
	await addOrder(runId)
	run = (await getRun(db(), runId))!
	const ordered = run.stops.find(s => s.orderCount === 1)!
	assert.deepEqual(run.editable, { run: true, deposit: false, stops: true, stopDetails: true })
	await assert.rejects(
		updateRun(db(), runId, { name: 'Renamed', orderDeadline: later, depositCents: 2500 }, now),
		/deposit can't change/,
	)
	await updateRun(db(), runId, { name: 'Again', orderDeadline: later, depositCents: 3000 }, now)
	await assert.rejects(deleteStop(db(), runId, ordered.id), /Astoria has orders/)
	await deleteStop(db(), runId, run.stops.find(s => s.id !== ordered.id)!.id)
	assert.equal((await getRun(db(), runId))!.stops.length, 1)
})

test("an open run's deadline stays in the future", async () => {
	const runId = await draftWithStop()
	await openRun(db(), runId, [row('V1')], now)
	const input = { name: 'Run', orderDeadline: now, depositCents: 2500 }
	await assert.rejects(updateRun(db(), runId, input, now), /must be in the future/)
})

test('ordering closes before any pickup starts', async () => {
	const runId = await draftWithStop() // deadline Dec 10, pickup Dec 12
	const afterPickup = new Date('2026-12-12T16:00:00Z')
	await assert.rejects(
		updateRun(db(), runId, { name: 'Run', orderDeadline: afterPickup, depositCents: 2500 }, now),
		/Pickup at Brooklyn would start before the order deadline/,
	)
	const tooEarly = {
		name: 'Early',
		address: '1 A St',
		pickupStart: new Date('2026-12-09T15:00:00Z'),
		pickupEnd: new Date('2026-12-09T17:00:00Z'),
	}
	await assert.rejects(addStop(db(), runId, tooEarly), /Pickup at Early/)
	const stopId = (await getRun(db(), runId))!.stops[0]!.id
	await assert.rejects(updateStop(db(), runId, stopId, tooEarly), /Pickup at Early/)
})

test('a closed run: only stop details can change; a done run: nothing', async () => {
	const runId = await draftWithStop()
	const stopId = (await getRun(db(), runId))!.stops[0]!.id
	const setStatus = (status: 'closed' | 'done') =>
		db().updateTable('delivery_runs').set({ status }).where('id', '=', runId).execute()

	await setStatus('closed')
	await updateStop(db(), runId, stopId, { name: 'Moved', address: '9 Side St', ...window(12) })
	assert.equal((await getRun(db(), runId))!.stops[0]!.address, '9 Side St')
	const input = { name: 'X', orderDeadline: deadline, depositCents: 2500 }
	await assert.rejects(updateRun(db(), runId, input, now), /closed: its details can't change/)
	const stop = { name: 'X', address: 'Y', ...window(12) }
	await assert.rejects(addStop(db(), runId, stop), /closed: its stops can't change/)
	await assert.rejects(deleteStop(db(), runId, stopId), /closed/)
	await assert.rejects(moveStop(db(), runId, stopId, 'up'), /closed/)

	await setStatus('done')
	await assert.rejects(updateStop(db(), runId, stopId, stop), /done: its stops can't change/)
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
