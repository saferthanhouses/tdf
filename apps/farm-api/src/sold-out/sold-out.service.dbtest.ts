// The sold-out sync against a real (throwaway) database, with Square's answer faked.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MenuRow } from '../menu/snapshot.js'
import { addStop, createRun, openRun } from '../runs/run.service.js'
import { useTestDatabase } from '../testing/database.js'
import { createSoldOutSync, syncSoldOut } from './sold-out.service.js'

const db = useTestDatabase()
const now = new Date('2026-12-05T12:00:00Z')

const row = (id: string, sort: number): MenuRow => ({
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
	sort,
})

async function runWith(ids: string[], status: 'open' | 'closed' = 'open') {
	await db()
		.updateTable('delivery_runs')
		.set({ status: 'done' })
		.where('status', '=', 'open')
		.execute()
	const runId = await createRun(db(), {
		name: 'Run',
		orderDeadline: new Date('2026-12-11T00:00:00Z'),
		depositCents: 2500,
	})
	await addStop(db(), runId, {
		name: 'Bushwick',
		address: 'Park',
		pickupStart: new Date('2026-12-12T15:00:00Z'),
		pickupEnd: new Date('2026-12-12T17:00:00Z'),
	})
	await openRun(
		db(),
		runId,
		ids.map((id, i) => row(id, i)),
		now,
	)
	if (status === 'closed') {
		await db().updateTable('delivery_runs').set({ status }).where('id', '=', runId).execute()
	}
	return runId
}

const soldOutOf = async (runId: number) =>
	(
		await db()
			.selectFrom('run_menu_items')
			.select('square_variation_id')
			.where('run_id', '=', runId)
			.where('sold_out', '=', true)
			.orderBy('square_variation_id')
			.execute()
	).map(r => r.square_variation_id)

test("the open run's menu follows Square: sold out, then back", async () => {
	const closed = await runWith(['PIE', 'LAMB'], 'closed')
	const runId = await runWith(['PIE', 'LAMB', 'EGGS'])
	let asked: string[] = []
	let answer = new Set(['LAMB', 'EGGS'])
	const check = async (ids: string[]) => {
		asked = ids
		return answer
	}

	const first = await syncSoldOut(db(), check)
	assert.deepEqual(asked.sort(), ['EGGS', 'LAMB', 'PIE'], 'only the open run is asked about')
	assert.deepEqual(await soldOutOf(runId), ['EGGS', 'LAMB'])
	assert.deepEqual(first.soldOut.length, 2)
	assert.deepEqual(await soldOutOf(closed), [], 'a closed run is left as it was')

	answer = new Set(['EGGS'])
	const second = await syncSoldOut(db(), check)
	assert.deepEqual(await soldOutOf(runId), ['EGGS'])
	assert.deepEqual(second.back, [`run ${runId}: LAMB (LAMB)`])
	assert.deepEqual([second.soldOut, (await syncSoldOut(db(), check)).back], [[], []])
})

test('no open run: Square is asked about nothing', async () => {
	await db()
		.updateTable('delivery_runs')
		.set({ status: 'done' })
		.where('status', '=', 'open')
		.execute()
	let calls = 0
	const report = await syncSoldOut(db(), async () => {
		calls++
		return new Set()
	})
	assert.deepEqual([report.checked, calls], [0, 0])
})

test('a failed sync is logged, not thrown, and the next kick still runs', async () => {
	const runId = await runWith(['PIE'])
	let fail = true
	const sync = createSoldOutSync({
		db: db(),
		check: async () => {
			if (fail) throw new Error('Square is down')
			return new Set(['PIE'])
		},
	})
	sync.kick()
	await sync.idle()
	fail = false
	sync.kick()
	await sync.idle()
	assert.deepEqual(await soldOutOf(runId), ['PIE'])
})
