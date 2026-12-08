// Delivery runs, their stops and menus: the rules the admin enforces. Owns the transactions and
// locks; queries are in the repository.
import type { Kysely } from 'kysely'
import type { Database, RunMessageKind, RunStatus } from '../database.js'
import type { MenuRow } from '../menu/snapshot.js'
import { MAX_INSTRUCTIONS, type RunInput, type StopInput } from './run.dto.js'
import { toMenuItemRows, toRunValues, toStopValues } from './run.mapper.js'
import { queueRunMessages } from '../notifications/notification.service.js'
import * as repo from './run.repository.js'

type Db = Kysely<Database>

// A rule was broken; the message is shown to the admin as is.
export class RunError extends Error {}

const ERRORS = {
	noRun: 'There is no such run',
	noStop: 'There is no such stop on this run',
	runName: 'Give the run a name',
	deposit: 'The deposit must be more than $0',
	depositLocked: "This run has orders, so its deposit can't change: customers have paid it",
	deadlineInPast: 'The run is open, so the order deadline must be in the future',
	stopName: 'Give the stop a name',
	address: 'Give the stop an address',
	instructions: `Keep the instructions under ${MAX_INSTRUCTIONS} characters`,
	window: 'The pickup window must end after it starts',
	hasOrders: 'This run already has orders, so its menu is frozen',
	deadlinePassed: 'The order deadline has passed: change it before opening',
	noStops: 'Add at least one stop before opening',
	emptyMenu: 'Nothing is available to order online: tick "Available to order online" in Square',
}
const notEditable = (status: string, what: string) =>
	`This run is ${status}: its ${what} can't change`
const menuFixed = (status: string) => `This run is ${status}: its menu can't change`
const notOpen = (status: string) => `This run is ${status}: only an open run can close`
export const CLOSE_INTERVAL_MS = 60_000
const stopHasOrders = (name: string) => `${name} has orders, so it can't be deleted`
const pickupBeforeDeadline = (name: string) =>
	`Pickup at ${name} would start before the order deadline: ordering must close first`

// What can change at each stage of a run. While it's open, customers see changes on /order straight
// away; those who have ordered aren't told, but their reminder has the current details.
export function editableParts(status: RunStatus, orderCount: number) {
	const beforeClosing = status === 'draft' || status === 'open'
	return {
		run: beforeClosing, // name and order deadline
		// Each order paid the deposit it was shown
		deposit: status === 'draft' || (status === 'open' && orderCount === 0),
		stops: beforeClosing, // add, reorder, and delete a stop nobody has ordered for
		// A stop's name, address, instructions and pickup window: until the run is done, since
		// pickup comes after ordering closes
		stopDetails: status !== 'done',
	}
}
export type EditableParts = ReturnType<typeof editableParts>

export const listRuns = (db: Db) => repo.findRuns(db)

export async function getRun(db: Db, runId: number) {
	const run = await repo.findRun(db, runId)
	if (!run) return undefined
	const [stops, menu, orderCount, stopOrders] = await Promise.all([
		repo.findStops(db, runId),
		repo.findMenu(db, runId),
		repo.countOrders(db, runId),
		repo.countOrdersByStop(db, runId),
	])
	return {
		...run,
		stops: stops.map(s => ({ ...s, orderCount: stopOrders.get(s.id) ?? 0 })),
		menu,
		orderCount,
		editable: editableParts(run.status, orderCount),
	}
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
	if ((input.instructions?.length ?? 0) > MAX_INSTRUCTIONS) {
		throw new RunError(ERRORS.instructions)
	}
	if (input.pickupEnd <= input.pickupStart) throw new RunError(ERRORS.window)
}

// Ordering closes before any pickup starts: customers can't order for a pickup already under way.
function checkDeadline(deadline: Date, stops: { name: string; pickup_start: Date }[]) {
	const early = stops.find(s => s.pickup_start <= deadline)
	if (early) throw new RunError(pickupBeforeDeadline(early.name))
}

// Locks the run for the rest of the transaction, so its status can't change underneath us, and
// checks that this part of it can still change.
async function lockFor(trx: Db, runId: number, part: keyof EditableParts, what: string) {
	const run = await repo.lockRun(trx, runId)
	if (!run) throw new RunError(ERRORS.noRun)
	const orderCount = await repo.countOrders(trx, runId)
	if (!editableParts(run.status, orderCount)[part]) {
		throw new RunError(notEditable(run.status, what))
	}
	return { ...run, orderCount }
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

export async function updateRun(db: Db, runId: number, input: RunInput, now = new Date()) {
	validateRun(input)
	await db.transaction().execute(async trx => {
		const run = await lockFor(trx, runId, 'run', 'details')
		const parts = editableParts(run.status, run.orderCount)
		if (input.depositCents !== run.deposit_cents && !parts.deposit) {
			throw new RunError(ERRORS.depositLocked)
		}
		// Closing early comes with closing runs; until then an open run keeps taking orders
		if (run.status === 'open' && input.orderDeadline <= now) {
			throw new RunError(ERRORS.deadlineInPast)
		}
		checkDeadline(input.orderDeadline, await repo.findStops(trx, runId))
		await repo.updateRunRow(trx, runId, toRunValues(input))
	})
}

export async function addStop(db: Db, runId: number, input: StopInput) {
	validateStop(input)
	return db.transaction().execute(async trx => {
		const run = await lockFor(trx, runId, 'stops', 'stops')
		const values = toStopValues(input)
		checkDeadline(run.order_deadline, [values])
		return repo.insertStop(trx, runId, values)
	})
}

export async function updateStop(db: Db, runId: number, stopId: number, input: StopInput) {
	validateStop(input)
	await db.transaction().execute(async trx => {
		const run = await lockFor(trx, runId, 'stopDetails', 'stops')
		await stopOf(trx, runId, stopId)
		const values = toStopValues(input)
		checkDeadline(run.order_deadline, [values])
		await repo.updateStopRow(trx, stopId, values)
	})
}

export async function deleteStop(db: Db, runId: number, stopId: number) {
	await db.transaction().execute(async trx => {
		await lockFor(trx, runId, 'stops', 'stops')
		const stop = await stopOf(trx, runId, stopId)
		// Any order, even a failed payment: it still points at the stop
		if ((await repo.countOrdersByStop(trx, runId)).get(stopId)) {
			throw new RunError(stopHasOrders(stop.name))
		}
		await repo.deleteStopRow(trx, stopId)
	})
}

// Swaps the stop with its neighbour above or below.
export async function moveStop(db: Db, runId: number, stopId: number, direction: 'up' | 'down') {
	await db.transaction().execute(async trx => {
		await lockFor(trx, runId, 'stops', 'stops')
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
		const run = await repo.lockRun(trx, runId)
		if (!run) throw new RunError(ERRORS.noRun)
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

// --- Closing

// Closes the run: no more orders, and the owner is owed its pick list, plus a warning if no run is
// left taking orders. In the transaction that closes it, so neither email can be lost.
async function close(trx: Db, run: { id: number }, now: Date) {
	await repo.updateRunRow(trx, run.id, { status: 'closed', closed_at: now })
	const kinds: RunMessageKind[] = ['pick_list']
	if (!(await repo.hasOpenRun(trx, now))) kinds.push('no_open_run')
	await queueRunMessages(trx, run.id, kinds, now)
}

// Every open run whose deadline has passed. Returns how many closed.
export async function closeDueRuns(db: Db, now = new Date()) {
	return db.transaction().execute(async trx => {
		const due = await repo.lockDueRuns(trx, now)
		for (const run of due) await close(trx, run, now)
		return due.length
	})
}

// "Close ordering now" in the admin, before the deadline
export async function closeRun(db: Db, runId: number, now = new Date()) {
	await db.transaction().execute(async trx => {
		const run = await repo.lockRun(trx, runId)
		if (!run) throw new RunError(ERRORS.noRun)
		if (run.status !== 'open') throw new RunError(notOpen(run.status))
		await close(trx, run, now)
	})
}

// Every minute: close what's due, then let the emails go. Rounds never overlap.
export function createRunCloser({ db, onClosed }: { db: Db; onClosed: () => void }) {
	let running = false
	async function tick() {
		if (running) return
		running = true
		try {
			const closed = await closeDueRuns(db)
			if (closed) {
				console.log(`closed ${closed} run(s) at their deadline`)
				onClosed()
			}
		} catch (err) {
			console.error('closing runs failed:', err)
		} finally {
			running = false
		}
	}
	return {
		tick,
		start(intervalMs = CLOSE_INTERVAL_MS) {
			void tick()
			const timer = setInterval(tick, intervalMs)
			return () => clearInterval(timer)
		},
	}
}
