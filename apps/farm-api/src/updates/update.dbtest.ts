// Farm updates against a real (throwaway) database: who each audience reaches, sending through the
// outbox, unsubscribing from an update, and the order form's opt-in.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import type { MenuRow } from '../menu/snapshot.js'
import type { EmailMessage } from '../notifications/notification.dto.js'
import { createMessageDelivery } from '../notifications/notification.service.js'
import { placeOrder } from '../orders/order.service.js'
import { addStop, createRun, openRun } from '../runs/run.service.js'
import { subscribe, unsubscribe } from '../subscribers/subscriber.service.js'
import { useTestDatabase } from '../testing/database.js'
import type { OrderStatus, UpdateAudience } from '../database.js'
import { findAudienceEmails } from './update.repository.js'
import {
	createDraft,
	listContacts,
	schedule,
	sendTest,
	startDueUpdates,
	stop,
	unschedule,
	UpdateError,
} from './update.service.js'

const db = useTestDatabase()
const now = new Date('2026-12-08T15:00:00Z')
const SITE = 'https://farm.example'
const OWNER = 'owner@example.com'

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

let run: { runId: number; stopId: number }
let orderNo = 0

beforeEach(async () => {
	for (const table of [
		'update_recipients',
		'farm_updates',
		'email_opt_outs',
		'subscriber',
		'order_messages',
		'order_lines',
		'orders',
	] as const) {
		await db().deleteFrom(table).execute()
	}
	await db()
		.updateTable('delivery_runs')
		.set({ status: 'done' })
		.where('status', '=', 'open')
		.execute()
	const runId = await createRun(db(), {
		name: 'December run',
		orderDeadline: new Date('2026-12-20T00:00:00Z'),
		depositCents: 2500,
	})
	const stopId = await addStop(db(), runId, {
		name: 'Bushwick',
		address: 'Maria Hernandez Park',
		pickupStart: new Date('2026-12-21T15:00:00Z'),
		pickupEnd: new Date('2026-12-21T17:00:00Z'),
	})
	await openRun(db(), runId, [row], now)
	run = { runId, stopId }
})

// An order as the database has it, straight in: only its email and status matter here
async function order(email: string, status: OrderStatus = 'confirmed') {
	await db()
		.insertInto('orders')
		.values({
			short_code: `T${++orderNo}`,
			run_id: run.runId,
			stop_id: run.stopId,
			name: 'Pat',
			email,
			phone: '(917) 555-0123',
			est_total_cents: 3000,
			deposit_cents: 2500,
			status,
		})
		.execute()
}

const draft = (audience: UpdateAudience = 'everyone') =>
	createDraft(db(), {
		subject: 'Winter deliveries are live',
		heading: 'Order now',
		body: 'Hello **friends**',
		image_url: null,
		button_text: null,
		button_url: null,
		audience,
	})

function fakeSender() {
	const sent: { message: EmailMessage; key: string }[] = []
	return {
		sent,
		sendEmail: async (message: EmailMessage, key: string) => {
			sent.push({ message, key })
			return { outcome: 'sent' as const, providerId: `id-${sent.length}` }
		},
	}
}

function delivery(
	sendEmail: ReturnType<typeof fakeSender>['sendEmail'],
	siteUrl: string | null = SITE,
) {
	return createMessageDelivery({
		db: db(),
		sendEmail,
		ownerEmail: OWNER,
		siteUrl,
		now: () => now,
		pause: async () => {},
	})
}

const status = async (id: number) =>
	(
		await db()
			.selectFrom('farm_updates')
			.select('status')
			.where('id', '=', id)
			.executeTakeFirstOrThrow()
	).status

async function setUpList() {
	await subscribe(db(), { email: 'sub@example.com', source: '/' })
	await subscribe(db(), { email: 'both@example.com', source: '/markets' })
	await subscribe(db(), { email: 'gone@example.com', source: '/' })
	const token = (
		await db()
			.selectFrom('subscriber')
			.select('unsubscribe_token')
			.where('email', '=', 'gone@example.com')
			.executeTakeFirstOrThrow()
	).unsubscribe_token
	await unsubscribe(db(), token)
	await order('Both@Example.com ') // the same person, typed differently
	await order('cust@example.com')
	await order('cust@example.com', 'fulfilled')
	await order('gone@example.com') // unsubscribed, so not a customer to email either
	await order('declined@example.com', 'failed')
	await order('abandoned@example.com', 'pending')
}

test('audiences: subscribers, paid customers, or both, never anyone who unsubscribed', async () => {
	await setUpList()
	assert.deepEqual(await findAudienceEmails(db(), 'subscribers'), [
		'both@example.com',
		'sub@example.com',
	])
	assert.deepEqual(await findAudienceEmails(db(), 'customers'), [
		'both@example.com',
		'cust@example.com',
	])
	assert.deepEqual(await findAudienceEmails(db(), 'everyone'), [
		'both@example.com',
		'cust@example.com',
		'sub@example.com',
	])
})

test('the audience page filters contacts by type and counts each', async () => {
	await setUpList()
	const { contacts, counts } = await listContacts(db(), 'customers_only')
	assert.deepEqual(
		contacts.map(c => [c.email, c.orders]),
		[['cust@example.com', 2]],
	)
	assert.deepEqual(counts, {
		all: 3,
		subscribers: 2,
		customers: 2,
		customers_only: 1,
		unsubscribed: 1,
	})
	const gone = (await listContacts(db(), 'unsubscribed')).contacts[0]
	assert.equal(gone?.email, 'gone@example.com')
	assert.equal(gone?.subscribed, false)
})

test('send now: one email each through the outbox, then the update is sent', async () => {
	await setUpList()
	const id = await draft('everyone')
	await schedule(db(), id, undefined, now)
	const fake = fakeSender()
	const report = await delivery(fake.sendEmail).runOnce()

	assert.equal(report.updates, 1)
	assert.equal(report.sent, 3)
	assert.deepEqual(
		fake.sent.map(s => s.message.to),
		['both@example.com', 'cust@example.com', 'sub@example.com'],
	)
	const first = fake.sent[0]!
	assert.match(first.key, new RegExp(`^update-${id}-\\d+$`))
	assert.equal(first.message.subject, 'Winter deliveries are live')
	assert.match(first.message.html, /Hello <strong>friends<\/strong>/)
	assert.match(
		first.message.headers!['List-Unsubscribe']!,
		/^<https:\/\/farm\.example\/api\/unsubscribe\?token=/,
	)
	assert.equal(await status(id), 'sent')

	// Nothing goes twice
	await delivery(fake.sendEmail).runOnce()
	assert.equal(fake.sent.length, 3)
})

test('a scheduled update waits for its time, and can go back to a draft until then', async () => {
	await subscribe(db(), { email: 'sub@example.com', source: '/' })
	const id = await draft('subscribers')
	const at = await schedule(db(), id, '2026-12-09T09:00', now) // 9am New York
	assert.deepEqual(at, new Date('2026-12-09T14:00:00Z'))
	await assert.rejects(schedule(db(), id, '2026-12-09T10:00', now), UpdateError)

	const fake = fakeSender()
	await delivery(fake.sendEmail).runOnce()
	assert.equal(fake.sent.length, 0)
	assert.equal(await status(id), 'scheduled')

	await unschedule(db(), id, now)
	assert.equal(await status(id), 'draft')
	await assert.rejects(schedule(db(), id, '2026-12-01T09:00', now), /That time has passed/)
})

test('without SITE_URL an update waits, scheduled, rather than going without an unsubscribe link', async () => {
	await subscribe(db(), { email: 'sub@example.com', source: '/' })
	const id = await draft('subscribers')
	await schedule(db(), id, undefined, now)
	const fake = fakeSender()
	await delivery(fake.sendEmail, null).runOnce()
	assert.equal(fake.sent.length, 0)
	assert.equal(await status(id), 'scheduled')
})

test('a test send goes to the owner, marked [Test], and changes nothing else', async () => {
	await subscribe(db(), { email: 'sub@example.com', source: '/' })
	const id = await draft('subscribers')
	await sendTest(db(), id, now)
	const fake = fakeSender()
	await delivery(fake.sendEmail).runOnce()
	assert.deepEqual(
		fake.sent.map(s => [s.message.to, s.message.subject]),
		[[OWNER, '[Test] Winter deliveries are live']],
	)
	assert.equal(await status(id), 'draft')
})

test("someone who unsubscribes after an update starts doesn't get it; stopping skips the rest", async () => {
	await subscribe(db(), { email: 'a@example.com', source: '/' })
	await subscribe(db(), { email: 'b@example.com', source: '/' })
	await subscribe(db(), { email: 'c@example.com', source: '/' })
	const id = await draft('subscribers')
	await schedule(db(), id, undefined, now)
	// Started (its recipients fixed) but not sent yet: a@ unsubscribes through its own link
	await startDueUpdates(db(), now)
	const tokenOf = async (email: string) =>
		(
			await db()
				.selectFrom('update_recipients')
				.select('unsubscribe_token')
				.where('update_id', '=', id)
				.where('email', '=', email)
				.executeTakeFirstOrThrow()
		).unsubscribe_token
	assert.equal(await unsubscribe(db(), await tokenOf('a@example.com')), true)

	const fake = fakeSender()
	await delivery(fake.sendEmail).runOnce()
	assert.deepEqual(
		fake.sent.map(s => s.message.to),
		['b@example.com', 'c@example.com'],
	)

	// Stopping one part way: nobody else gets it
	const second = await draft('subscribers')
	await schedule(db(), second, undefined, now)
	await startDueUpdates(db(), now)
	await stop(db(), second, now)
	await delivery(fake.sendEmail).runOnce()
	assert.equal(fake.sent.length, 2)
	assert.equal(await status(second), 'cancelled')
})

test("a past customer's unsubscribe link opts them out of every later update, until they sign up", async () => {
	await order('cust@example.com')
	const id = await draft('customers')
	await schedule(db(), id, undefined, now)
	const fake = fakeSender()
	await delivery(fake.sendEmail).runOnce()
	const token = new URL(
		fake.sent[0]!.message.headers!['List-Unsubscribe']!.slice(1, -1),
	).searchParams.get('token')!

	assert.equal(await unsubscribe(db(), token), true)
	assert.equal(await unsubscribe(db(), token), true, 'twice is fine')
	assert.deepEqual(await findAudienceEmails(db(), 'everyone'), [])

	await subscribe(db(), { email: 'cust@example.com', source: '/' })
	assert.deepEqual(await findAudienceEmails(db(), 'customers'), ['cust@example.com'])
})

test("unsubscribing from a subscriber link also keeps them out of the customers' audience", async () => {
	await subscribe(db(), { email: 'jo@example.com', source: '/' })
	await order('jo@example.com')
	const { unsubscribe_token } = await db()
		.selectFrom('subscriber')
		.select('unsubscribe_token')
		.executeTakeFirstOrThrow()
	await unsubscribe(db(), unsubscribe_token)
	assert.deepEqual(await findAudienceEmails(db(), 'customers'), [])
})

test('ticking "Send me farm updates" when ordering adds them to the list', async () => {
	const base = {
		runId: run.runId,
		stopId: run.stopId,
		lines: [{ variationId: 'PIE', qty: 1 }],
		name: 'Pat Doe',
		phone: '(917) 555-0123',
		cardToken: 'cnon:ok',
	}
	const deps = {
		checkSoldOut: async () => new Set<string>(),
		charge: async () => ({ outcome: 'paid' as const, paymentId: `PAY_${++orderNo}` }),
		now,
	}
	await placeOrder(
		db(),
		{ ...base, email: 'yes@example.com', idempotencyKey: 'optin-yes-1', updates: true },
		deps,
	)
	await placeOrder(db(), { ...base, email: 'no@example.com', idempotencyKey: 'optin-no-1' }, deps)
	const subscribers = await db().selectFrom('subscriber').select(['email', 'source']).execute()
	assert.deepEqual(subscribers, [{ email: 'yes@example.com', source: '/order' }])
})
