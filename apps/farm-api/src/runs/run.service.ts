// Delivery runs, their stops and menus: the rules the admin enforces. Owns the transactions and
// locks; queries are in the repository.
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import type { MenuRow } from '../menu/snapshot.js'
import type { RunInput, StopInput } from './run.dto.js'
import { toMenuItemRows, toRunValues, toStopValues } from './run.mapper.js'
import * as repo from './run.repository.js'

type Db = Kysely<Database>

// A rule was broken; the message is shown to the admin as is.
export class RunError extends Error {}

const ERRORS = {
	noRun: 'There is no such run',
	noStop: 'There is no such stop on this run',
	runName: 'Give the run a name',
	deposit: 'The deposit must be more than $0',
	stopName: 'Give the stop a name',
	address: 'Give the stop an address',
	window: 'The pickup window must end after it starts',
	hasOrders: 'This run already has orders, so its menu is frozen',
	deadlinePassed: 'The order deadline has passed: change it before opening',
	noStops: 'Add at least one stop before opening',
	emptyMenu: 'Nothing is available to order online: tick "Available to order online" in Square',
}
const draftOnly = (status: string) => `This run is ${status}: only draft runs can be edited`
const menuFixed = (status: string) => `This run is ${status}: its menu can't change`

export const listRuns = (db: Db) => repo.findRuns(db)

export async function getRun(db: Db, runId: number) {
	const run = await repo.findRun(db, runId)
	if (!run) return undefined
	const [stops, menu, orderCount] = await Promise.all([
		repo.findStops(db, runId),
		repo.findMenu(db, runId),
		repo.countOrders(db, runId),
	])
	return { ...run, stops, menu, orderCount }
}

export type RunDetail = NonNullable<Awaited<ReturnType<typeof getRun>>>

function validateRun(input: RunInput) {
	if (!input.name.trim()) throw new RunError(ERRORS.runName)
	if (!Number.isInteger(input.depositCents) || input.depositCents <= 0) {
		throw new RunError(ERRORS.deposit)
	}
}

function validateStop(input: StopInput) {
	if (!input.name.trim()) throw new RunError(ERRORS.stopName)
	if (!input.address.trim()) throw new RunError(ERRORS.address)
	if (input.pickupEnd <= input.pickupStart) throw new RunError(ERRORS.window)
}

async function lockRun(trx: Db, runId: number) {
	const run = await repo.lockRun(trx, runId)
	if (!run) throw new RunError(ERRORS.noRun)
	return run
}

// The spec allows editing a run and its stops only while it's a draft.
async function lockDraft(trx: Db, runId: number) {
	const run = await lockRun(trx, runId)
	if (run.status !== 'draft') throw new RunError(draftOnly(run.status))
	return run
}

async function stopOf(trx: Db, runId: number, stopId: number) {
	const stop = await repo.findStop(trx, runId, stopId)
	if (!stop) throw new RunError(ERRORS.noStop)
	return stop
}

export async function createRun(db: Db, input: RunInput) {
	validateRun(input)
	return repo.insertRun(db, toRunValues(input))
}

export async function updateRun(db: Db, runId: number, input: RunInput) {
	validateRun(input)
	await db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		await repo.updateRunRow(trx, runId, toRunValues(input))
	})
}

export async function addStop(db: Db, runId: number, input: StopInput) {
	validateStop(input)
	return db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		return repo.insertStop(trx, runId, toStopValues(input))
	})
}

export async function updateStop(db: Db, runId: number, stopId: number, input: StopInput) {
	validateStop(input)
	await db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		await stopOf(trx, runId, stopId)
		await repo.updateStopRow(trx, stopId, toStopValues(input))
	})
}

export async function deleteStop(db: Db, runId: number, stopId: number) {
	await db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		await stopOf(trx, runId, stopId)
		await repo.deleteStopRow(trx, stopId)
	})
}

// Swaps the stop with its neighbour above or below.
export async function moveStop(db: Db, runId: number, stopId: number, direction: 'up' | 'down') {
	await db.transaction().execute(async trx => {
		await lockDraft(trx, runId)
		await stopOf(trx, runId, stopId)
		const stops = await repo.findStops(trx, runId)
		const i = stops.findIndex(s => s.id === stopId)
		const j = direction === 'up' ? i - 1 : i + 1
		if (j < 0 || j >= stops.length) return
		;[stops[i], stops[j]] = [stops[j]!, stops[i]!]
		// Renumber 0..n so ties from older data can't stick.
		for (const [sort, s] of stops.entries()) await repo.updateStopRow(trx, s.id, { sort })
	})
}

// Opens a draft run with this menu, or replaces the menu of an open run that has no orders yet.
// The order step must lock the run row too (FOR SHARE) when it inserts an order, so a refresh and a
// first order can't interleave.
export async function openRun(db: Db, runId: number, rows: MenuRow[], now = new Date()) {
	await db.transaction().execute(async trx => {
		const run = await lockRun(trx, runId)
		const refresh = run.status === 'open'
		if (run.status !== 'draft' && !refresh) throw new RunError(menuFixed(run.status))
		if (refresh && (await repo.countOrders(trx, runId)) > 0) throw new RunError(ERRORS.hasOrders)
		if (run.order_deadline <= now) throw new RunError(ERRORS.deadlinePassed)
		if (!(await repo.findStops(trx, runId)).length) throw new RunError(ERRORS.noStops)
		if (!rows.length) throw new RunError(ERRORS.emptyMenu)

		await repo.replaceMenu(trx, runId, toMenuItemRows(runId, rows))
		await repo.updateRunRow(trx, runId, { status: 'open', opened_at: run.opened_at ?? now })
	})
}
