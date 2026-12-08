// The owner's daily summary: queued at 9pm New York for a day with activity, sent once to the
// farm's orders address, and the same email if it has to be retried. Its own database, so the
// only orders are the ones placed here.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from 'kysely'
import type { MenuRow } from '../menu/snapshot.js'
import { placeOrder } from '../orders/order.service.js'
import type { ChargeResult } from '../orders/payments.js'
import { addStop, createRun, openRun } from '../runs/run.service.js'
import { useTestDatabase } from '../testing/database.js'
import type { EmailMessage, SendResult } from './notification.dto.js'
import { createMessageDelivery } from './notification.service.js'

const db = useTestDatabase()
// Thu Dec 10: its summary covers Wed 9pm to Thu 9pm New York (Dec 10 02:00 to Dec 11 02:00 UTC)
const DAY = '2026-12-10'
const ninePm = new Date('2026-12-11T02:00:00Z')
const during = new Date('2026-12-10T15:00:00Z') // 10am Thursday
const twoDaysBefore = new Date('2026-12-08T15:00:00Z') // before even Wednesday's summary
const OWNER = 'orders@example.com'
// Orders are placed while the run is open, then dated to when the test needs them
const ORDERING_AT = new Date('2026-12-05T12:00:00Z')

const row: MenuRow = {
	squareItemId: 'ITEM_PIE',
	squareVariationId: 'PIE',
	itemName: 'Pie',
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
}

let key = 0
async function setUpRun() {
	// One open run at a time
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
		pickupStart: new Date('2026-12-12T15:00:00Z'),
		pickupEnd: new Date('2026-12-12T17:00:00Z'),
	})
	await openRun(db(), runId, [row], new Date('2026-12-01T12:00:00Z'))
	return { runId, stopId }
}

// Places an order with Square faked, then pins when it was placed.
async function order(
	run: { runId: number; stopId: number },
	name: string,
	placedAt: Date,
	charge: ChargeResult = { outcome: 'paid', paymentId: `PAY_${key}` },
) {
	const placing = placeOrder(
		db(),
		{
			...run,
			lines: [{ variationId: 'PIE', qty: 2 }],
			name,
			email: 'customer@example.com',
			phone: '(917) 555-0123',
			idempotencyKey: `summary-key-${++key}`,
			cardToken: 'cnon:x',
		},
		{ checkSoldOut: async () => new Set(), charge: async () => charge, now: ORDERING_AT },
	)
	// Only a declined payment is expected to throw
	await placing.catch(err => {
		if (charge.outcome === 'paid') throw err
	})
	await sql`update orders set created_at = ${placedAt} where name = ${name}`.execute(db())
}

function fakeEmail(results: SendResult[] = []) {
	const summaries: { message: EmailMessage; key: string }[] = []
	return {
		summaries,
		sendEmail: async (message: EmailMessage, key: string): Promise<SendResult> => {
			const sent: SendResult = { outcome: 'sent', providerId: 's1' }
			// Scripted answers are for summaries; customer emails just go
			if (!key.startsWith('summary-')) return sent
			summaries.push({ message, key })
			return (results.length > 1 ? results.shift() : results[0]) ?? sent
		},
	}
}

const summary = (day: string) =>
	db().selectFrom('daily_summaries').selectAll().where('day', '=', day).executeTakeFirst()

test('a quiet day: recorded as skipped, nothing sent', async () => {
	const fake = fakeEmail()
	const delivery = createMessageDelivery({
		db: db(),
		...fake,
		ownerEmail: OWNER,
		now: () => new Date('2026-12-04T02:30:00Z'), // 9:30pm Thu Dec 3
	})
	await delivery.runOnce()
	const quiet = await summary('2026-12-03')
	assert.equal(quiet?.status, 'skipped')
	assert.equal(quiet?.last_error, 'no orders, payment attempts or new subscribers that day')
	assert.equal(fake.summaries.length, 0)
})

test("at 9pm: the day's orders and the run so far, sent once to the orders address", async () => {
	const run = await setUpRun()
	await order(run, 'Earlier Customer', twoDaysBefore)
	await order(run, 'Pat Doe', during)
	await order(run, 'Lee Declined', during, {
		outcome: 'declined',
		code: 'GENERIC_DECLINE',
		message: 'Declined',
	})

	let clock = new Date(ninePm.getTime() - 60_000) // 8:59pm
	const fake = fakeEmail([
		{ outcome: 'retry', detail: 'Resend HTTP 503' },
		{ outcome: 'sent', providerId: 's1' },
	])
	const delivery = createMessageDelivery({ db: db(), ...fake, ownerEmail: OWNER, now: () => clock })
	await delivery.runOnce()
	assert.equal(await summary(DAY), undefined, 'not before 9pm')

	clock = ninePm
	const report = await delivery.runOnce()
	assert.equal(report.summaries, 1)
	assert.equal(fake.summaries.length, 1)
	const first = fake.summaries[0]!
	assert.equal(first.key, `summary-${DAY}`)
	assert.equal(first.message.to, OWNER)
	assert.equal(first.message.subject, "Orders for Thu, Dec 10: 1 new, 1 didn't go through")
	const text = first.message.text
	assert.ok(text.includes('Pat Doe, Bushwick: 2 × Pie: $60.00'), text)
	assert.ok(text.includes('Lee Declined (card declined)'), text)
	assert.ok(!text.includes('Earlier Customer'), "yesterday's order isn't new today")
	assert.ok(text.includes('The run so far: 2 orders · deposits $50.00 · estimated $120.00'), text)
	assert.ok(text.includes('By stop: Bushwick 2') && text.includes('- 4 × Pie'), text)
	assert.equal((await summary(DAY))?.status, 'pending', 'retrying')

	// An order after 9pm doesn't change the retried summary: it's the same email, same key
	await order(run, 'After Nine', new Date(ninePm.getTime() + 30 * 60_000))
	clock = new Date(ninePm.getTime() + 2 * 60_000)
	await delivery.runOnce()
	assert.equal(fake.summaries.length, 2)
	assert.deepEqual(fake.summaries[1], first)
	const sent = await summary(DAY)
	assert.equal(sent?.status, 'sent')
	assert.equal(sent?.provider_id, 's1')

	// Never again for that day
	clock = new Date(ninePm.getTime() + 3600_000)
	await delivery.runOnce()
	assert.equal(fake.summaries.length, 2)
})

test('the server was down at 9pm: the next morning still sends it', async () => {
	const run = await setUpRun()
	await order(run, 'Sam Roe', new Date('2026-12-15T15:00:00Z')) // Tue Dec 15
	const fake = fakeEmail()
	await createMessageDelivery({
		db: db(),
		...fake,
		ownerEmail: OWNER,
		now: () => new Date('2026-12-16T13:00:00Z'), // 8am Wed
	}).runOnce()
	assert.equal(fake.summaries.length, 1)
	assert.equal(fake.summaries[0]!.key, 'summary-2026-12-15')
	assert.equal((await summary('2026-12-15'))?.status, 'sent')
})

test('email not set up: the summary is skipped', async () => {
	const run = await setUpRun()
	await order(run, 'Kim Poe', new Date('2026-12-20T15:00:00Z'))
	await createMessageDelivery({
		db: db(),
		sendEmail: null,
		ownerEmail: null,
		now: () => new Date('2026-12-21T02:00:00Z'),
	}).runOnce()
	const skipped = await summary('2026-12-20')
	assert.equal(skipped?.status, 'skipped')
	assert.equal(skipped?.last_error, "email isn't set up")
})

// Signs someone up, dated as the test needs (created_at is set by the database)
async function subscriber(email: string, at: Date, unsubscribedAt: Date | null = null) {
	await db()
		.insertInto('subscriber')
		.values({ email, source: '/markets', unsubscribed_at: unsubscribedAt })
		.execute()
	await sql`update subscriber set created_at = ${at} where email = ${email}`.execute(db())
}

test('a day with only new farm updates subscribers still gets a summary, about them', async () => {
	// Thu Dec 24: Wed 9pm to Thu 9pm New York is Dec 24 02:00 to Dec 25 02:00 UTC
	const day = '2026-12-24'
	const at9pm = new Date('2026-12-25T02:00:00Z')
	const thursday = new Date('2026-12-24T15:00:00Z')
	await subscriber('old@example.com', new Date('2026-12-20T15:00:00Z'))
	await subscriber('new@example.com', thursday)
	await subscriber('gone@example.com', thursday, new Date('2026-12-24T20:00:00Z'))
	await subscriber('later-gone@example.com', thursday)

	let clock = at9pm
	const fake = fakeEmail([
		{ outcome: 'retry', detail: 'Resend HTTP 503' },
		{ outcome: 'sent', providerId: 's2' },
	])
	const delivery = createMessageDelivery({ db: db(), ...fake, ownerEmail: OWNER, now: () => clock })
	await delivery.runOnce()
	assert.equal(fake.summaries.length, 1)
	const first = fake.summaries[0]!
	assert.equal(first.key, `summary-${day}`)
	assert.equal(first.message.subject, 'New subscribers for Thu, Dec 24: 2')
	const text = first.message.text
	assert.ok(text.includes('- new@example.com (from /markets)'), text)
	assert.ok(text.includes('- later-gone@example.com (from /markets)'), text)
	assert.ok(!text.includes('- gone@example.com'), 'unsubscribed again before 9pm')
	assert.ok(!text.includes('old@example.com'), "an earlier day's subscriber isn't new")
	assert.ok(text.includes('3 people on the list in all.'), text)

	// Unsubscribing after 9pm doesn't change the retried summary: same email, same key
	await db()
		.updateTable('subscriber')
		.set({ unsubscribed_at: new Date(at9pm.getTime() + 60_000) })
		.where('email', '=', 'later-gone@example.com')
		.execute()
	clock = new Date(at9pm.getTime() + 2 * 60_000)
	await delivery.runOnce()
	assert.equal(fake.summaries.length, 2)
	assert.deepEqual(fake.summaries[1], first)
	assert.equal((await summary(day))?.status, 'sent')
})
