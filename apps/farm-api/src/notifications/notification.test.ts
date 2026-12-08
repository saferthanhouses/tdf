import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarFile } from './calendar.js'
import { loadNotificationConfig } from './notification.config.js'
import { toConfirmationEmail, toDailySummaryEmail, toReminderEmail } from './notification.mapper.js'
import type { OrderForMessage, PlacedOrderRow } from './notification.repository.js'
import { retryDelayMs, summaryWindow } from './notification.service.js'
import { resendSender } from './resend.js'

// --- Settings

test('email needs all three settings, and is optional', () => {
	assert.deepEqual(loadNotificationConfig({}), {
		missing: ['RESEND_API_KEY', 'EMAIL_FROM', 'OWNER_EMAIL'],
	})
	assert.deepEqual(
		loadNotificationConfig({
			RESEND_API_KEY: 're_x',
			EMAIL_FROM: 'Thistledown Farm <orders@example.com>',
			OWNER_EMAIL: ' orders@example.com ',
		}),
		{
			resendApiKey: 're_x',
			from: 'Thistledown Farm <orders@example.com>',
			ownerEmail: 'orders@example.com',
		},
	)
	assert.deepEqual(loadNotificationConfig({ RESEND_API_KEY: 're_x' }), {
		missing: ['EMAIL_FROM', 'OWNER_EMAIL'],
	})
})

// --- Resend

const respond =
	(status: number, body: unknown, seen?: { url?: string; init?: RequestInit }) =>
	async (url: string | URL | Request, init?: RequestInit) => {
		if (seen) Object.assign(seen, { url: String(url), init })
		return new Response(JSON.stringify(body), { status })
	}
const email = { to: 'pat@example.com', subject: 'S', html: '<p>H</p>', text: 'T' }
const settings = {
	resendApiKey: 're_secret',
	from: 'Farm <o@example.com>',
	ownerEmail: 'joe@example.com',
}

test('Resend: the request carries the key, idempotency key, reply-to and attachments', async () => {
	const seen: { url?: string; init?: RequestInit } = {}
	const send = resendSender(settings, respond(200, { id: 'email-1' }, seen) as typeof fetch)
	const result = await send(
		{ ...email, attachments: [{ filename: 'pickup.ics', content: 'QkVHSU4=' }] },
		'order-1-confirmation',
	)
	assert.deepEqual(result, { outcome: 'sent', providerId: 'email-1' })
	assert.equal(seen.url, 'https://api.resend.com/emails')
	const headers = seen.init!.headers as Record<string, string>
	assert.equal(headers.Authorization, 'Bearer re_secret')
	assert.equal(headers['Idempotency-Key'], 'order-1-confirmation')
	assert.deepEqual(JSON.parse(seen.init!.body as string), {
		from: 'Farm <o@example.com>',
		to: ['pat@example.com'],
		reply_to: 'joe@example.com',
		subject: 'S',
		html: '<p>H</p>',
		text: 'T',
		attachments: [{ filename: 'pickup.ics', content: 'QkVHSU4=' }],
	})
})

test('Resend: a message can send replies somewhere other than the farm', async () => {
	const seen: { url?: string; init?: RequestInit } = {}
	const send = resendSender(settings, respond(200, { id: 'email-2' }, seen) as typeof fetch)
	await send({ ...email, replyTo: 'visitor@example.com' }, 'contact-1')
	assert.equal(JSON.parse(seen.init!.body as string).reply_to, 'visitor@example.com')
})

test('Resend: invalid requests rejected; setup problems, limits and outages retried', async () => {
	const outcome = async (status: number, name: string) =>
		(
			await resendSender(settings, respond(status, { name, message: 'm' }) as typeof fetch)(
				email,
				'k',
			)
		).outcome
	assert.equal(await outcome(422, 'validation_error'), 'rejected')
	assert.equal(await outcome(400, 'validation_error'), 'rejected')
	assert.equal(await outcome(409, 'invalid_idempotent_request'), 'rejected')
	assert.equal(await outcome(409, 'concurrent_idempotent_requests'), 'retry')
	assert.equal(await outcome(401, 'validation_error'), 'retry') // a bad key: fix it and it goes
	assert.equal(await outcome(403, 'validation_error'), 'retry') // domain not verified yet
	assert.equal(await outcome(429, 'rate_limit_exceeded'), 'retry')
	assert.equal(await outcome(500, 'application_error'), 'retry')

	const down = resendSender(settings, (async () => {
		throw new Error('ECONNRESET')
	}) as typeof fetch)
	const result = await down(email, 'k')
	assert.equal(result.outcome, 'retry')
	assert.ok(!JSON.stringify(result).includes('re_secret'), 'errors never include the API key')
})

// --- Calendar file

test('calendar file: CRLF lines, UTC times, escaped text, long lines folded at 75 bytes', () => {
	const ics = calendarFile({
		uid: 'order-1@orders.thistledown',
		stamp: new Date('2026-12-05T12:00:00Z'),
		start: new Date('2026-12-12T15:00:00Z'),
		end: new Date('2026-12-12T17:00:00Z'),
		summary: 'Pick up order #ABC234',
		location: 'Bushwick, Maria Hernandez Park; Brooklyn',
		description: 'é'.repeat(60),
	})
	assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'))
	assert.match(ics, /\r\nDTSTART:20261212T150000Z\r\n/)
	assert.match(ics, /\r\nDTEND:20261212T170000Z\r\n/)
	assert.match(ics, /\r\nLOCATION:Bushwick\\, Maria Hernandez Park\\; Brooklyn\r\n/)
	for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line)
	// Unfolding gives back the description, with no character split
	assert.ok(ics.replace(/\r\n /g, '').includes(`DESCRIPTION:${'é'.repeat(60)}`))
})

// --- The messages

const order: OrderForMessage = {
	id: '7b0c1d9e-0000-4000-8000-000000000001',
	run_id: 1,
	short_code: 'ABC234',
	name: 'Pat <script>',
	email: 'pat@example.com',
	status: 'confirmed',
	est_total_cents: 9025,
	deposit_cents: 2500,
	created_at: new Date('2026-12-05T12:00:00Z'),
	run_name: 'December run',
	order_deadline: new Date('2026-12-11T00:00:00Z'), // Thu, Dec 10, 7:00 PM in New York
	stop_name: 'Bushwick',
	address: 'Maria Hernandez Park, Brooklyn',
	instructions: 'North gate & benches\nLook for the white van',
	pickup_start: new Date('2026-12-12T15:00:00Z'), // Sat 10am New York
	pickup_end: new Date('2026-12-12T17:00:00Z'),
	lines: [
		{
			item_name: 'Pie',
			variation_name: 'Regular',
			qty: 1,
			pricing: 'fixed',
			est_price_cents: 2500,
		},
		{
			item_name: 'Lamb leg',
			variation_name: 'Bone-in',
			qty: 1,
			pricing: 'per_lb',
			est_price_cents: 6525,
		},
	],
}

test('confirmation: everything the spec asks for, in HTML and text, with the pickup .ics', () => {
	const message = toConfirmationEmail(order)
	assert.equal(message.to, 'pat@example.com')
	assert.equal(message.subject, 'Order #ABC234 confirmed: pickup Sat, Dec 12')
	for (const body of [message.html, message.text]) {
		for (const expected of [
			'ABC234',
			'Bushwick',
			'Maria Hernandez Park, Brooklyn',
			'Sat, Dec 12, 10:00 AM – 12:00 PM',
			'1 × Pie',
			'1 × Lamb leg (Bone-in)',
			'~$65.25',
			'~$90.25', // estimated total, marked: one item is by weight
			'$25.00',
			'~$65.25', // balance
			'Your deposit is applied toward your total at pickup.',
			'Deposits are non-refundable.',
			'reply to this email before Thu, Dec 10, 7:00 PM',
			'Priced by weight',
		]) {
			assert.ok(body.includes(expected), `missing "${expected}"`)
		}
		assert.ok(!body.includes('(Regular)'), 'the default variation name is left out')
	}
	assert.ok(message.html.includes('Pat &lt;script&gt;') && !message.html.includes('<script>'))
	const ics = Buffer.from(message.attachments![0]!.content, 'base64').toString()
	assert.equal(message.attachments![0]!.filename, 'pickup.ics')
	assert.match(ics, /DTSTART:20261212T150000Z/)
	// Without it, some clients show × – ’ as mojibake
	assert.ok(message.html.includes('<meta charset="utf-8">'))
	assert.ok(toReminderEmail(order).html.includes('<meta charset="utf-8">'))
})

test('pickup instructions: with the address in the confirmation, reminder and calendar', () => {
	for (const message of [toConfirmationEmail(order), toReminderEmail(order)]) {
		assert.ok(message.text.includes('North gate & benches\nLook for the white van'))
		assert.ok(message.html.includes('North gate &amp; benches<br>Look for the white van'))
	}
	const ics = Buffer.from(toConfirmationEmail(order).attachments![0]!.content, 'base64').toString()
	assert.ok(ics.replace(/\r\n /g, '').includes('North gate & benches\\nLook for the white van'))

	// None set: nothing extra
	const plain = toConfirmationEmail({ ...order, instructions: null })
	assert.ok(!plain.text.includes('null') && !plain.html.includes('null'))
	assert.ok(plain.text.includes('Maria Hernandez Park, Brooklyn\nSat, Dec 12'))
})

test('messages are the same every time (so a retried send matches its idempotency key)', () => {
	assert.deepEqual(toConfirmationEmail(order), toConfirmationEmail(order))
	assert.deepEqual(toReminderEmail(order), toReminderEmail(order))
})

test('fixed prices only: totals are not marked as estimates', () => {
	const fixed = { ...order, est_total_cents: 2500, lines: [order.lines[0]!] }
	const { text } = toConfirmationEmail(fixed)
	assert.ok(text.includes('Estimated total: $25.00') && !text.includes('~'))
})

test('reminder: stop, address, window and order number', () => {
	const message = toReminderEmail(order)
	assert.equal(message.subject, 'Reminder: pick up order #ABC234 on Sat, Dec 12')
	for (const expected of ['ABC234', 'Bushwick', 'Maria Hernandez Park', '10:00 AM – 12:00 PM']) {
		assert.ok(message.text.includes(expected) && message.html.includes(expected), expected)
	}
})

// --- Daily summary

test('the summary covers 9pm to 9pm New York time, across a DST change', () => {
	assert.deepEqual(summaryWindow('2026-12-10'), {
		from: new Date('2026-12-10T02:00:00Z'),
		until: new Date('2026-12-11T02:00:00Z'),
	})
	// Clocks went back on Nov 1: that day had 25 hours
	assert.deepEqual(summaryWindow('2026-11-01'), {
		from: new Date('2026-11-01T01:00:00Z'),
		until: new Date('2026-11-02T02:00:00Z'),
	})
})

const placedRow = (overrides: Partial<PlacedOrderRow>): PlacedOrderRow => ({
	id: 'o1',
	short_code: 'ABC234',
	status: 'confirmed',
	name: 'Pat Doe',
	est_total_cents: 6000,
	created_at: new Date('2026-12-10T15:00:00Z'),
	run_id: 1,
	run_name: 'December run',
	order_deadline: new Date('2026-12-11T00:00:00Z'),
	stop_name: 'Bushwick',
	...overrides,
})

const summaryData = {
	to: 'orders@example.com',
	until: new Date('2026-12-11T02:00:00Z'),
	subscribers: [],
	listSize: 40,
	placed: [
		placedRow({}),
		placedRow({ id: 'o2', short_code: 'DEF567', name: 'Lee <b>', status: 'failed' }),
		placedRow({ id: 'o3', short_code: 'GHJ789', name: 'Sam Roe', est_total_cents: 6525 }),
	],
	lines: [
		{
			order_id: 'o1',
			item_name: 'Pie',
			variation_name: 'Regular',
			qty: 2,
			pricing: 'fixed' as const,
		},
		{
			order_id: 'o2',
			item_name: 'Pie',
			variation_name: 'Regular',
			qty: 1,
			pricing: 'fixed' as const,
		},
		{
			order_id: 'o3',
			item_name: 'Lamb',
			variation_name: 'Bone-in',
			qty: 1,
			pricing: 'per_lb' as const,
		},
	],
	totals: {
		orders: [
			{
				id: 'o0',
				run_id: 1,
				est_total_cents: 6525,
				deposit_cents: 2500,
				stop_name: 'Astoria',
				sort: 0,
			},
			{
				id: 'o1',
				run_id: 1,
				est_total_cents: 6000,
				deposit_cents: 2500,
				stop_name: 'Bushwick',
				sort: 1,
			},
		],
		items: [
			{ run_id: 1, item_name: 'Pie', variation_name: 'Regular', pricing: 'fixed' as const, qty: 2 },
			{
				run_id: 1,
				item_name: 'Lamb',
				variation_name: 'Bone-in',
				pricing: 'per_lb' as const,
				qty: 1,
			},
		],
	},
}

test("daily summary: the day's orders, what didn't go through, and the run's totals", () => {
	const message = toDailySummaryEmail(summaryData)
	assert.equal(message.to, 'orders@example.com')
	assert.equal(message.subject, "Orders for Thu, Dec 10: 2 new, 1 didn't go through")
	for (const expected of [
		"2 new orders in the 24 hours to 9pm, and 1 payment that didn't go through.",
		'December run (orders close Thu, Dec 10, 7:00 PM)',
		'#ABC234 Pat Doe, Bushwick: 2 × Pie: $60.00',
		'#GHJ789 Sam Roe, Bushwick: 1 × Lamb (Bone-in): ~$65.25',
		'#DEF567 Lee <b> (card declined)',
		'The run so far: 2 orders · deposits $50.00 · estimated ~$125.25',
		'By stop: Astoria 1 · Bushwick 1',
		'- 2 × Pie',
		'- 1 × Lamb (Bone-in)',
	]) {
		assert.ok(message.text.includes(expected), `missing "${expected}"`)
	}
	assert.ok(message.html.includes('Lee &lt;b&gt;') && !message.html.includes('Lee <b>'))
	assert.ok(message.html.includes('<meta charset="utf-8">'))
	assert.deepEqual(toDailySummaryEmail(summaryData), message, 'the same every time')
	assert.ok(!message.text.includes('subscriber'), 'no subscribers section without new ones')
})

const newSubscribers = [
	{ email: 'jo@example.com', source: '/markets', created_at: new Date('2026-12-10T15:00:00Z') },
	{ email: 'kim<x>@example.com', source: null, created_at: new Date('2026-12-10T18:00:00Z') },
]

test('daily summary: new farm updates subscribers, after the orders', () => {
	const message = toDailySummaryEmail({ ...summaryData, subscribers: newSubscribers, listSize: 42 })
	assert.equal(
		message.subject,
		"Orders for Thu, Dec 10: 2 new, 1 didn't go through, 2 new subscribers",
	)
	const text = message.text
	for (const expected of [
		'New farm updates subscribers (2):',
		'- jo@example.com (from /markets)',
		'- kim<x>@example.com',
		'42 people on the list in all.',
	]) {
		assert.ok(text.includes(expected), `missing "${expected}"`)
	}
	assert.ok(text.indexOf('To prepare:') < text.indexOf('New farm updates subscribers'))
	assert.ok(message.html.includes('kim&lt;x&gt;@example.com'))
})

test('daily summary: a day with only new subscribers is about them', () => {
	const message = toDailySummaryEmail({
		...summaryData,
		placed: [],
		lines: [],
		totals: { orders: [], items: [] },
		subscribers: newSubscribers.slice(0, 1),
		listSize: 1,
	})
	assert.equal(message.subject, 'New subscribers for Thu, Dec 10: 1')
	assert.ok(message.text.startsWith('New subscribers for Thu, Dec 10'))
	assert.ok(message.text.includes('1 new farm updates subscriber in the 24 hours to 9pm.'))
	assert.ok(message.text.includes('1 person on the list in all.'))
	assert.ok(!message.text.includes('order'), 'nothing about orders')
})

test('retries back off from a minute, doubling, up to six hours', () => {
	assert.deepEqual([1, 2, 3, 4, 9, 10, 11].map(retryDelayMs), [
		60_000,
		120_000,
		240_000,
		480_000,
		256 * 60_000,
		6 * 3600_000,
		6 * 3600_000,
	])
})
