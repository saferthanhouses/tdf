// Closing runs at the deadline (and by hand), the owner's pick list and the "no open run" warning,
// against a real (throwaway) database with Square and Resend faked.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { MenuRow } from '../menu/snapshot.js'
import type { EmailMessage, SendResult } from '../notifications/notification.dto.js'
import { createMessageDelivery, loadPickList } from '../notifications/notification.service.js'
import { OrderError, placeOrder } from '../orders/order.service.js'
import { useTestDatabase } from '../testing/database.js'
import { addStop, closeDueRuns, closeRun, createRun, openRun, RunError } from './run.service.js'

const db = useTestDatabase()
const openedAt = new Date('2026-12-05T12:00:00Z')
const deadline = new Date('2026-12-11T00:00:00Z')
const afterDeadline = new Date('2026-12-11T00:01:00Z')

const menuRow = (id: string, name: string, sort: number, perLb = false): MenuRow => ({
	squareItemId: `ITEM_${id}`,
	squareVariationId: id,
	itemName: name,
	variationName: id === 'LAMB_BONE' ? 'Bone-in' : 'Regular',
	category: null,
	description: null,
	imageUrls: [],
	pricing: perLb ? 'per_lb' : 'fixed',
	unitPriceCents: perLb ? 1800 : 3000,
	avgWeightLb: perLb ? 3 : null,
	estPriceCents: perLb ? 5400 : 3000,
	maxQty: null,
	soldOut: false,
	sort,
})
const MENU = [menuRow('PIE', 'Pie', 0), menuRow('LAMB_BONE', 'Lamb leg', 1, true)]

let key = 0

// A fresh open run with two stops; every other open run is set aside first
async function openRunWith(orderDeadline = deadline) {
	await db()
		.updateTable('delivery_runs')
		.set({ status: 'done' })
		.where('status', 'in', ['open', 'closed'])
		.execute()
	const runId = await createRun(db(), { name: 'December run', orderDeadline, depositCents: 2500 })
	const stop = (name: string, instructions?: string) =>
		addStop(db(), runId, {
			name,
			address: `${name} Park`,
			instructions,
			pickupStart: new Date('2026-12-12T15:00:00Z'),
			pickupEnd: new Date('2026-12-12T17:00:00Z'),
		})
	const bushwick = await stop('Bushwick', 'By the north gate')
	const parkSlope = await stop('Park Slope')
	await openRun(db(), runId, MENU, openedAt)
	return { runId, bushwick, parkSlope }
}

async function order(
	runId: number,
	stopId: number,
	lines: { variationId: string; qty: number }[],
	name: string,
	paid = true,
) {
	return placeOrder(
		db(),
		{
			runId,
			stopId,
			lines,
			name,
			email: `${name.toLowerCase()}@example.com`,
			phone: '(917) 555-0123',
			idempotencyKey: `close-key-${++key}`,
			cardToken: 'cnon:ok',
		},
		{
			checkSoldOut: async () => new Set(),
			charge: async () =>
				paid
					? { outcome: 'paid', paymentId: `PAY_${key}` }
					: { outcome: 'declined', code: 'GENERIC_DECLINE', message: 'Declined' },
			now: openedAt,
		},
	).catch(err => {
		if (paid) throw err
	})
}

const runRow = (id: number) =>
	db().selectFrom('delivery_runs').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
const runMessages = (id: number) =>
	db()
		.selectFrom('run_messages')
		.select(['kind', 'status'])
		.where('run_id', '=', id)
		.orderBy('kind')
		.execute()

function sender() {
	const sent: { message: EmailMessage; key: string }[] = []
	return {
		sent,
		sendEmail: async (message: EmailMessage, k: string): Promise<SendResult> => {
			sent.push({ message, key: k })
			return { outcome: 'sent', providerId: `re_${sent.length}` }
		},
	}
}

beforeEach(() => {
	key += 100
})

test('a run closes at its deadline, not before, owing the pick list and warning', async () => {
	const { runId } = await openRunWith()
	assert.equal(await closeDueRuns(db(), new Date(deadline.getTime() - 1000)), 0)
	assert.equal((await runRow(runId)).status, 'open')

	assert.equal(await closeDueRuns(db(), afterDeadline), 1)
	const run = await runRow(runId)
	assert.deepEqual([run.status, run.closed_at], ['closed', afterDeadline])
	assert.deepEqual(await runMessages(runId), [
		{ kind: 'pick_list', status: 'pending' },
		{ kind: 'no_open_run', status: 'pending' },
	])
	assert.equal(await closeDueRuns(db(), afterDeadline), 0, 'closing again does nothing')
})

test('no warning when another run is still taking orders', async () => {
	const { runId } = await openRunWith()
	// A later run, open alongside it
	const next = await createRun(db(), {
		name: 'January run',
		orderDeadline: new Date('2027-01-08T00:00:00Z'),
		depositCents: 2500,
	})
	await addStop(db(), next, {
		name: 'Bushwick',
		address: 'Park',
		pickupStart: new Date('2027-01-09T15:00:00Z'),
		pickupEnd: new Date('2027-01-09T17:00:00Z'),
	})
	await openRun(db(), next, MENU, openedAt)

	await closeDueRuns(db(), afterDeadline)
	assert.deepEqual(await runMessages(runId), [{ kind: 'pick_list', status: 'pending' }])
	assert.equal((await runRow(next)).status, 'open')
})

test('closing by hand: before the deadline, open runs only, and orders stop', async () => {
	const { runId, bushwick } = await openRunWith()
	await closeRun(db(), runId, openedAt)
	assert.equal((await runRow(runId)).status, 'closed')
	assert.equal((await runMessages(runId)).length, 2)
	await assert.rejects(closeRun(db(), runId, openedAt), RunError)
	await assert.rejects(
		order(runId, bushwick, [{ variationId: 'PIE', qty: 2 }], 'Late'),
		(err: unknown) => err instanceof OrderError && err.code === 'run_closed',
	)
})

test('the pick list: totals per item in menu order, confirmed orders by stop', async () => {
	const { runId, bushwick, parkSlope } = await openRunWith()
	await order(runId, bushwick, [{ variationId: 'LAMB_BONE', qty: 1 }], 'Ana')
	await order(
		runId,
		parkSlope,
		[
			{ variationId: 'PIE', qty: 2 },
			{ variationId: 'LAMB_BONE', qty: 2 },
		],
		'Ben',
	)
	await order(runId, bushwick, [{ variationId: 'PIE', qty: 5 }], 'Declined', false)

	const list = await loadPickList(db(), runId)
	assert.deepEqual(list.items, [
		{ name: 'Pie', qty: 2, byWeight: false },
		{ name: 'Lamb leg (Bone-in)', qty: 3, byWeight: true },
	])
	assert.deepEqual(
		list.stops.map(s => [s.name, s.instructions, s.orders.map(o => o.name)]),
		[
			['Bushwick', 'By the north gate', ['Ana']],
			['Park Slope', null, ['Ben']],
		],
	)
	// Ben: 2 × $30 + 2 × ~$54 = ~$168, $25 paid
	const ben = list.stops[1]!.orders[0]!
	assert.deepEqual(
		[ben.estTotalText, ben.depositText, ben.balanceText],
		['~$168.00', '$25.00', '~$143.00'],
	)
	assert.deepEqual(
		[list.totals.orders, list.totals.estTotalText, list.totals.balanceText],
		[2, '~$222.00', '~$172.00'],
	)
})

test('closing sends the owner the pick list and the warning, once', async () => {
	const { runId, bushwick } = await openRunWith()
	await order(runId, bushwick, [{ variationId: 'PIE', qty: 2 }], 'Ana')
	await closeDueRuns(db(), afterDeadline)

	const { sent, sendEmail } = sender()
	const delivery = createMessageDelivery({
		db: db(),
		sendEmail,
		ownerEmail: 'orders@example.com',
		now: () => afterDeadline,
	})
	await delivery.runOnce()
	await delivery.runOnce()

	const runEmails = sent.filter(s => s.key.startsWith(`run-${runId}-`))
	assert.deepEqual(runEmails.map(s => s.key).sort(), [
		`run-${runId}-no_open_run`,
		`run-${runId}-pick_list`,
	])
	const pick = runEmails.find(s => s.key.endsWith('pick_list'))!.message
	assert.equal(pick.to, 'orders@example.com')
	assert.equal(pick.subject, 'Pick list: December run (1 order)')
	assert.match(pick.text, /To bring:\n- 2 × Pie\n/)
	assert.match(pick.text, /Bushwick \(1\)\n.*\nBushwick Park\nBy the north gate\n/)
	assert.match(
		pick.text,
		/#[A-Z0-9]{6} Ana, \(917\) 555-0123\n {2}2 × Pie\n {2}\$60\.00 · paid \$25\.00 · due \$35\.00/,
	)
	assert.match(pick.text, /Park Slope \(0\)\n[\s\S]*No orders\./)
	assert.match(pick.html, /By the north gate/)
	const warning = runEmails.find(s => s.key.endsWith('no_open_run'))!.message
	assert.equal(warning.subject, 'Online ordering has no open run')
	assert.deepEqual(await runMessages(runId), [
		{ kind: 'pick_list', status: 'sent' },
		{ kind: 'no_open_run', status: 'sent' },
	])
})

test('the warning is skipped if a run opened before it went out', async () => {
	const { runId } = await openRunWith()
	await closeDueRuns(db(), afterDeadline)
	// The owner opens the next run before delivery gets to the warning
	const next = await createRun(db(), {
		name: 'January run',
		orderDeadline: new Date('2027-01-08T00:00:00Z'),
		depositCents: 2500,
	})
	await addStop(db(), next, {
		name: 'Bushwick',
		address: 'Park',
		pickupStart: new Date('2027-01-09T15:00:00Z'),
		pickupEnd: new Date('2027-01-09T17:00:00Z'),
	})
	await openRun(db(), next, MENU, afterDeadline)

	const { sent, sendEmail } = sender()
	await createMessageDelivery({
		db: db(),
		sendEmail,
		ownerEmail: 'orders@example.com',
		now: () => afterDeadline,
	}).runOnce()
	assert.deepEqual(
		sent.map(s => s.key).filter(k => k.startsWith(`run-${runId}-`)),
		[`run-${runId}-pick_list`],
	)
	assert.deepEqual(await runMessages(runId), [
		{ kind: 'pick_list', status: 'sent' },
		{ kind: 'no_open_run', status: 'skipped' },
	])
})
