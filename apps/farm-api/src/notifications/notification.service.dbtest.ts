import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'kysely'
import type { MenuRow } from '../menu/snapshot.js'
import type { OrderInput } from '../orders/order.dto.js'
import { placeOrder } from '../orders/order.service.js'
import type { ChargeResult } from '../orders/payments.js'
import { addStop, createRun, openRun } from '../runs.js'
import { useTestDatabase } from '../testing/database.js'
import type { EmailMessage, PushMessage, SendResult } from './notification.dto.js'
import { createMessageDelivery } from './notification.service.js'

const db = useTestDatabase()
const placedAt = new Date('2026-12-05T12:00:00Z')
// Pickup Sat Dec 12, 10am–noon New York: the reminder is due Fri Dec 11, 9am New York (14:00 UTC).
const pickupStart = new Date('2026-12-12T15:00:00Z')
const reminderDue = new Date('2026-12-11T14:00:00Z')

const row: MenuRow = {
	squareItemId: 'ITEM_PIE',
	squareVariationId: 'PIE',
	itemName: 'Pie',
	variationName: 'Regular',
	description: null,
	imageUrls: [],
	pricing: 'fixed',
	unitPriceCents: 3000,
	avgWeightLb: null,
	estPriceCents: 3000,
	maxQty: null,
	soldOut: false,
	sort: 0,
}

let run: { runId: number; stopId: number }
let key = 0

beforeEach(async () => {
	await db()
		.updateTable('delivery_runs')
		.set({ status: 'done' })
		.where('status', '=', 'open')
		.execute()
	const runId = await createRun(db(), {
		name: 'December run',
		orderDeadline: new Date('2026-12-11T00:00:00Z'),
		depositCents: 2500,
	})
	const stopId = await addStop(db(), runId, {
		name: 'Bushwick',
		address: 'Maria Hernandez Park',
		pickupStart,
		pickupEnd: new Date('2026-12-12T17:00:00Z'),
	})
	await openRun(db(), runId, [row], placedAt)
	run = { runId, stopId }
})

const input = (): OrderInput => ({
	runId: run.runId,
	stopId: run.stopId,
	lines: [{ variationId: 'PIE', qty: 1 }],
	name: 'Pat Doe',
	email: 'pat@example.com',
	phone: '(917) 555-0123',
	idempotencyKey: `notify-key-${++key}`,
	cardToken: 'cnon:card-nonce-ok',
})

// Places an order through the real order service, with Square faked.
async function order(charge: ChargeResult = { outcome: 'paid', paymentId: `PAY_${key}` }) {
	let confirmed = 0
	const placed = await placeOrder(db(), input(), {
		checkSoldOut: async () => new Set(),
		charge: async () => charge,
		onConfirmed: () => confirmed++,
		now: placedAt,
	})
	const { id } = await db()
		.selectFrom('orders')
		.select('id')
		.where('short_code', '=', placed.orderNumber)
		.executeTakeFirstOrThrow()
	// The database stamps created_at with the real clock; pin it so reminder timing is predictable.
	await sql`update orders set created_at = ${placedAt} where id = ${id}`.execute(db())
	return { id, confirmed }
}

const messages = (orderId: string) =>
	db()
		.selectFrom('order_messages')
		.selectAll()
		.where('order_id', '=', orderId)
		.orderBy('kind')
		.execute()
const message = async (orderId: string, kind: string) =>
	(await messages(orderId)).find(m => m.kind === kind)

// Fake senders: record what they were given, answer with the next result (or the last one).
function senders(emailResults: SendResult[] = [], pushResults: SendResult[] = []) {
	const sent = {
		emails: [] as { message: EmailMessage; key: string }[],
		pushes: [] as PushMessage[],
	}
	const next = (results: SendResult[]): SendResult =>
		(results.length > 1 ? results.shift() : results[0]) ?? { outcome: 'sent', providerId: 'id-1' }
	return {
		sent,
		sendEmail: async (message: EmailMessage, key: string) => {
			sent.emails.push({ message, key })
			return next(emailResults)
		},
		sendPush: async (message: PushMessage) => {
			sent.pushes.push(message)
			return next(pushResults)
		},
	}
}

// --- Queuing

test('a paid order queues its confirmation and the owner alert, and kicks delivery', async () => {
	const { id, confirmed } = await order()
	const queued = await messages(id)
	assert.deepEqual(
		queued.map(m => [m.kind, m.status, m.attempts]),
		[
			['confirmation', 'pending', 0],
			['owner_alert', 'pending', 0],
		],
	)
	assert.equal(confirmed, 1)
})

test('a declined order queues nothing', async () => {
	await assert.rejects(order({ outcome: 'declined', code: 'GENERIC_DECLINE', message: 'Declined' }))
	const owed = await db().selectFrom('order_messages').select('order_id').execute()
	const declined = await db()
		.selectFrom('orders')
		.select('id')
		.where('status', '=', 'failed')
		.execute()
	assert.ok(declined.length > 0)
	assert.ok(!owed.some(m => declined.some(o => o.id === m.order_id)))
})

// --- Delivery

test('delivery sends the confirmation by email and the alert by push, once', async () => {
	const { id } = await order()
	const fake = senders(
		[{ outcome: 'sent', providerId: 'resend-1' }],
		[{ outcome: 'sent', providerId: 'ntfy-1' }],
	)
	const delivery = createMessageDelivery({ db: db(), ...fake, now: () => placedAt })

	const report = await delivery.runOnce()
	assert.ok(report.sent >= 2)
	const confirmation = fake.sent.emails.find(e => e.key === `${id}-confirmation`)
	assert.ok(confirmation, 'confirmation sent, keyed by order and kind')
	assert.equal(confirmation.message.to, 'pat@example.com')
	assert.ok(fake.sent.pushes.some(p => p.title.startsWith('New order #')))

	const sent = await message(id, 'confirmation')
	assert.equal(sent?.status, 'sent')
	assert.equal(sent?.provider_id, 'resend-1')
	assert.equal(sent?.attempts, 1)
	assert.deepEqual(sent?.sent_at, placedAt)

	// Nothing left to send for this order
	const before = fake.sent.emails.length
	await delivery.runOnce()
	assert.equal(fake.sent.emails.filter(e => e.key.startsWith(id)).length, 1)
	assert.equal(fake.sent.emails.length, before)
})

test('no answer: retried later with backoff, then sent', async () => {
	const { id } = await order()
	let clock = placedAt
	const fake = senders([
		{ outcome: 'retry', detail: 'Resend HTTP 500' },
		{ outcome: 'sent', providerId: 'r2' },
	])
	const delivery = createMessageDelivery({ db: db(), ...fake, now: () => clock })

	await delivery.runOnce()
	const waiting = await message(id, 'confirmation')
	assert.equal(waiting?.status, 'pending')
	assert.equal(waiting?.attempts, 1)
	assert.equal(waiting?.last_error, 'Resend HTTP 500')
	assert.deepEqual(waiting?.next_attempt_at, new Date(placedAt.getTime() + 60_000))

	// Not due yet: not tried again
	const tries = () => fake.sent.emails.filter(e => e.key === `${id}-confirmation`).length
	clock = new Date(placedAt.getTime() + 30_000)
	await delivery.runOnce()
	assert.equal(tries(), 1)

	clock = new Date(placedAt.getTime() + 61_000)
	await delivery.runOnce()
	assert.equal(tries(), 2)
	const sent = await message(id, 'confirmation')
	assert.equal(sent?.status, 'sent')
	assert.equal(sent?.attempts, 2)
	assert.equal(sent?.last_error, null)
})

test('a message the provider rejects is marked failed and not retried', async () => {
	const { id } = await order()
	const fake = senders([{ outcome: 'rejected', detail: 'Resend HTTP 422 validation_error' }])
	await createMessageDelivery({ db: db(), ...fake, now: () => placedAt }).runOnce()
	const failed = await message(id, 'confirmation')
	assert.equal(failed?.status, 'failed')
	assert.equal(failed?.last_error, 'Resend HTTP 422 validation_error')
})

test('a channel that is not set up: its messages are skipped, the other channel still sends', async () => {
	const { id } = await order()
	const fake = senders()
	await createMessageDelivery({
		db: db(),
		sendEmail: fake.sendEmail,
		sendPush: null,
		now: () => placedAt,
	}).runOnce()
	assert.equal((await message(id, 'confirmation'))?.status, 'sent')
	const alert = await message(id, 'owner_alert')
	assert.equal(alert?.status, 'skipped')
	assert.equal(alert?.last_error, "push isn't set up")
})

test('a message for an order that is no longer confirmed is skipped', async () => {
	const { id } = await order()
	await db().updateTable('orders').set({ status: 'cancelled' }).where('id', '=', id).execute()
	const fake = senders()
	await createMessageDelivery({ db: db(), ...fake, now: () => placedAt }).runOnce()
	assert.equal((await message(id, 'confirmation'))?.status, 'skipped')
	assert.ok(!fake.sent.emails.some(e => e.key.startsWith(id)))
})

// --- Reminders

test('reminders: queued from 9am New York the day before pickup, sent once', async () => {
	const { id } = await order()
	let clock = new Date(reminderDue.getTime() - 60_000) // 8:59am New York
	const fake = senders()
	const delivery = createMessageDelivery({ db: db(), ...fake, now: () => clock })

	await delivery.runOnce()
	assert.equal(await message(id, 'reminder'), undefined, 'not due yet')

	clock = reminderDue
	await delivery.runOnce()
	const reminder = await message(id, 'reminder')
	assert.equal(reminder?.status, 'sent')
	const sent = fake.sent.emails.find(e => e.key === `${id}-reminder`)
	assert.ok(sent?.message.subject.startsWith('Reminder: pick up order #'))

	clock = new Date(reminderDue.getTime() + 3600_000)
	await delivery.runOnce()
	assert.equal(fake.sent.emails.filter(e => e.key === `${id}-reminder`).length, 1)
})

test('no reminder for an order placed after the reminder time, or one not confirmed', async () => {
	const late = await order()
	await sql`update orders set created_at = ${new Date(reminderDue.getTime() + 60_000)} where id = ${late.id}`.execute(
		db(),
	)
	const cancelled = await order()
	await db()
		.updateTable('orders')
		.set({ status: 'cancelled' })
		.where('id', '=', cancelled.id)
		.execute()

	const delivery = createMessageDelivery({
		db: db(),
		...senders(),
		now: () => new Date(reminderDue.getTime() + 2 * 3600_000),
	})
	await delivery.runOnce()
	assert.equal(await message(late.id, 'reminder'), undefined)
	assert.equal(await message(cancelled.id, 'reminder'), undefined)
})

test('a reminder still waiting when pickup starts is skipped', async () => {
	const { id } = await order()
	let clock = reminderDue
	const fake = senders([{ outcome: 'retry', detail: 'down' }])
	const delivery = createMessageDelivery({ db: db(), ...fake, now: () => clock })
	await delivery.runOnce()
	assert.equal((await message(id, 'reminder'))?.status, 'pending')

	clock = pickupStart
	await delivery.runOnce()
	const reminder = await message(id, 'reminder')
	assert.equal(reminder?.status, 'skipped')
	assert.equal(reminder?.last_error, 'pickup has already started')
})

test('kicks during a round run one more round, never two at once', async () => {
	await order()
	let active = 0
	let maxActive = 0
	const slow = async (): Promise<SendResult> => {
		active++
		maxActive = Math.max(maxActive, active)
		await new Promise(r => setTimeout(r, 20))
		active--
		return { outcome: 'sent', providerId: null }
	}
	const delivery = createMessageDelivery({
		db: db(),
		sendEmail: slow,
		sendPush: slow,
		now: () => placedAt,
	})
	delivery.kick()
	delivery.kick()
	delivery.kick()
	await delivery.idle()
	assert.equal(maxActive, 1)
})
