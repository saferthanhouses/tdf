// Delivery runs, their stops and menus: the rules the admin enforces. Every function takes the
// Kysely instance, so tests run them against a throwaway database.
import { sql, type Kysely } from 'kysely'
import type { Database, RunStatus } from './database.js'
import type { MenuRow } from './menu/snapshot.js'

type Db = Kysely<Database>

// A rule was broken; the message is shown to the admin as is.
export class RunError extends Error {}

export interface RunInput {
	name: string
	orderDeadline: Date
	depositCents: number
}

export interface StopInput {
	name: string
	address: string
	pickupStart: Date
	pickupEnd: Date
}

// count(*) is a bigint, which pg returns as a string; these counts are small.
const count = sql<number>`count(*)::int`.as('n')

export async function listRuns(db: Db) {
	return db
		.selectFrom('delivery_runs as r')
		.select(['r.id', 'r.name', 'r.status', 'r.order_deadline', 'r.deposit_cents'])
		.select(eb => [
			eb.selectFrom('stops').whereRef('stops.run_id', '=', 'r.id').select(count).as('stop_count'),
			eb.selectFrom('run_menu_items').whereRef('run_menu_items.run_id', '=', 'r.id').select(count).as('item_count'),
			eb.selectFrom('orders').whereRef('orders.run_id', '=', 'r.id').select(count).as('order_count'),
		])
		.orderBy('r.order_deadline', 'desc')
		.execute()
}

export async function getRun(db: Db, runId: number) {
	const run = await db.selectFrom('delivery_runs').selectAll().where('id', '=', runId).executeTakeFirst()
	if (!run) return undefined
	const [stops, menu, orders] = await Promise.all([
		db.selectFrom('stops').selectAll().where('run_id', '=', runId).orderBy('sort').orderBy('id').execute(),
		db.selectFrom('run_menu_items').selectAll().where('run_id', '=', runId).orderBy('sort').execute(),
		countOrders(db, runId),
	])
	return { ...run, stops, menu, orderCount: orders }
}

async function countOrders(db: Db, runId: number) {
	const { n } = await db
		.selectFrom('orders')
		.where('run_id', '=', runId)
		.select(eb => eb.fn.countAll<string>().as('n'))
		.executeTakeFirstOrThrow()
	return Number(n)
}

function validateRun(input: RunInput) {
	if (!input.name.trim()) throw new RunError('Give the run a name')
	if (!Number.isInteger(input.depositCents) || input.depositCents <= 0) throw new RunError('The deposit must be more than $0')
}

export async function createRun(db: Db, input: RunInput) {
	validateRun(input)
	const { id } = await db
		.insertInto('delivery_runs')
		.values({ name: input.name.trim(), order_deadline: input.orderDeadline, deposit_cents: input.depositCents })
		.returning('id')
		.executeTakeFirstOrThrow()
	return id
}

// Locks the run for the rest of the transaction, so its status can't change underneath us.
async function lockRun(trx: Db, runId: number) {
	const run = await trx.selectFrom('delivery_runs').selectAll().where('id', '=', runId).forUpdate().executeTakeFirst()
	if (!run) throw new RunError('There is no such run')
	return run
}

// The spec allows editing a run and its stops only while it's a draft.
async function lockDraft(trx: Db, runId: number) {
	const run = await lockRun(trx, runId)
	if (run.status !== 'draft') throw new RunError(`This run is ${run.status}: only draft runs can be edited`)
	return run
}

export async function updateRun(db: Db, runId: number, input: RunInput) {
	validateRun(input)
	await db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		await trx
			.updateTable('delivery_runs')
			.set({ name: input.name.trim(), order_deadline: input.orderDeadline, deposit_cents: input.depositCents })
			.where('id', '=', runId)
			.execute()
	})
}

function validateStop(input: StopInput) {
	if (!input.name.trim()) throw new RunError('Give the stop a name')
	if (!input.address.trim()) throw new RunError('Give the stop an address')
	if (input.pickupEnd <= input.pickupStart) throw new RunError('The pickup window must end after it starts')
}

const stopValues = (input: StopInput) => ({
	name: input.name.trim(),
	address: input.address.trim(),
	pickup_start: input.pickupStart,
	pickup_end: input.pickupEnd,
})

export async function addStop(db: Db, runId: number, input: StopInput) {
	validateStop(input)
	return db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		const { id } = await trx
			.insertInto('stops')
			.values(eb => ({
				...stopValues(input),
				run_id: runId,
				// Last in the list
				sort: eb.selectFrom('stops').where('run_id', '=', runId).select(sql<number>`coalesce(max(sort) + 1, 0)`.as('s')),
			}))
			.returning('id')
			.executeTakeFirstOrThrow()
		return id
	})
}

async function stopOf(trx: Db, runId: number, stopId: number) {
	const stop = await trx.selectFrom('stops').selectAll().where('id', '=', stopId).where('run_id', '=', runId).executeTakeFirst()
	if (!stop) throw new RunError('There is no such stop on this run')
	return stop
}

export async function updateStop(db: Db, runId: number, stopId: number, input: StopInput) {
	validateStop(input)
	await db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		await stopOf(trx, runId, stopId)
		await trx.updateTable('stops').set(stopValues(input)).where('id', '=', stopId).execute()
	})
}

export async function deleteStop(db: Db, runId: number, stopId: number) {
	await db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		await stopOf(trx, runId, stopId)
		await trx.deleteFrom('stops').where('id', '=', stopId).execute()
	})
}

// Swaps the stop with its neighbour above or below.
export async function moveStop(db: Db, runId: number, stopId: number, direction: 'up' | 'down') {
	await db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		await stopOf(trx, runId, stopId)
		const stops = await trx.selectFrom('stops').select(['id']).where('run_id', '=', runId).orderBy('sort').orderBy('id').execute()
		const i = stops.findIndex(s => s.id === stopId)
		const j = direction === 'up' ? i - 1 : i + 1
		if (j < 0 || j >= stops.length) return
		;[stops[i], stops[j]] = [stops[j]!, stops[i]!]
		// Renumber 0..n so ties from older data can't stick.
		for (const [sort, s] of stops.entries()) await trx.updateTable('stops').set({ sort }).where('id', '=', s.id).execute()
	})
}

// Opens a draft run with this menu, or replaces the menu of an open run that has no orders yet.
// The order step must lock the run row too (FOR SHARE) when it inserts an order, so a refresh and a
// first order can't interleave.
export async function openRun(db: Db, runId: number, rows: MenuRow[], now = new Date()) {
	await db.transaction().execute(async trx => {
		const run = await lockRun(trx, runId)
		const refresh = run.status === 'open'
		if (run.status !== 'draft' && !refresh) throw new RunError(`This run is ${run.status}: its menu can't change`)
		if (refresh && (await countOrders(trx, runId)) > 0) {
			throw new RunError('This run already has orders, so its menu is frozen')
		}
		if (run.order_deadline <= now) throw new RunError('The order deadline has passed: change it before opening')
		const { n } = await trx
			.selectFrom('stops')
			.where('run_id', '=', runId)
			.select(eb => eb.fn.countAll<string>().as('n'))
			.executeTakeFirstOrThrow()
		if (Number(n) === 0) throw new RunError('Add at least one stop before opening')
		if (!rows.length) throw new RunError('Nothing is available to order online: tick "Available to order online" in Square')

		await trx.deleteFrom('run_menu_items').where('run_id', '=', runId).execute()
		await trx
			.insertInto('run_menu_items')
			.values(
				rows.map(r => ({
					run_id: runId,
					square_item_id: r.squareItemId,
					square_variation_id: r.squareVariationId,
					item_name: r.itemName,
					variation_name: r.variationName,
					description: r.description,
					image_urls: JSON.stringify(r.imageUrls),
					pricing: r.pricing,
					unit_price_cents: r.unitPriceCents,
					avg_weight_lb: r.avgWeightLb,
					est_price_cents: r.estPriceCents,
					max_qty: r.maxQty,
					sold_out: r.soldOut,
					sort: r.sort,
				})),
			)
			.execute()
		await trx
			.updateTable('delivery_runs')
			.set({ status: 'open' satisfies RunStatus, opened_at: run.opened_at ?? now })
			.where('id', '=', runId)
			.execute()
	})
}
