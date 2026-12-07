import { test } from 'node:test'
import assert from 'node:assert/strict'
import { calendarFile } from './calendar.js'
import { loadNotificationConfig } from './notification.config.js'
import { toConfirmationEmail, toOwnerAlert, toReminderEmail } from './notification.mapper.js'
import type { OrderForMessage } from './notification.repository.js'
import { retryDelayMs } from './notification.service.js'
import { ntfySender } from './ntfy.js'
import { resendSender } from './resend.js'

// --- Settings

test('email needs all three settings; ntfy needs a topic URL; both are optional', () => {
	assert.deepEqual(loadNotificationConfig({}), {
		email: { missing: ['RESEND_API_KEY', 'EMAIL_FROM', 'OWNER_EMAIL'] },
		ntfy: null,
	})
	assert.deepEqual(
		loadNotificationConfig({
			RESEND_API_KEY: 're_x',
			EMAIL_FROM: 'Thistledown Farm <orders@example.com>',
			OWNER_EMAIL: 'joe@example.com',
			NTFY_URL: 'https://ntfy.sh/thistledown-abc123',
			NTFY_TOKEN: 'tk_x',
		}),
		{
			email: {
				resendApiKey: 're_x',
				from: 'Thistledown Farm <orders@example.com>',
				replyTo: 'joe@example.com',
			},
			ntfy: { topicUrl: 'https://ntfy.sh/thistledown-abc123', token: 'tk_x' },
		},
	)
	assert.deepEqual(loadNotificationConfig({ RESEND_API_KEY: 're_x' }).email, {
		missing: ['EMAIL_FROM', 'OWNER_EMAIL'],
	})
	assert.throws(() => loadNotificationConfig({ NTFY_URL: 'https://ntfy.sh/' }), /full topic URL/)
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
	replyTo: 'joe@example.com',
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

test('Resend: invalid requests are rejected; setup problems, limits and outages are retried', async () => {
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

// --- ntfy

test('ntfy: posts the body to the topic with a title, tags and optional token', async () => {
	const seen: { url?: string; init?: RequestInit } = {}
	const push = ntfySender(
		{ topicUrl: 'https://ntfy.sh/topic', token: 'tk' },
		respond(200, { id: 'm1' }, seen) as typeof fetch,
	)
	assert.deepEqual(await push({ title: 'New order #ABC234', body: 'Body', tags: ['package'] }), {
		outcome: 'sent',
		providerId: 'm1',
	})
	assert.equal(seen.url, 'https://ntfy.sh/topic')
	assert.equal(seen.init!.body, 'Body')
	assert.deepEqual(seen.init!.headers, {
		Title: 'New order #ABC234',
		Tags: 'package',
		Authorization: 'Bearer tk',
	})
	const bad = ntfySender(
		{ topicUrl: 'https://ntfy.sh/t' },
		respond(400, { error: 'x' }) as typeof fetch,
	)
	assert.equal((await bad({ title: 't', body: 'b' })).outcome, 'rejected')
	const limited = ntfySender({ topicUrl: 'https://ntfy.sh/t' }, respond(429, {}) as typeof fetch)
	assert.equal((await limited({ title: 't', body: 'b' })).outcome, 'retry')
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

test('owner alert: order number, stop, item count and estimated total; no customer details', () => {
	const alert = toOwnerAlert({ ...order, lines: [{ ...order.lines[0]!, qty: 2 }, order.lines[1]!] })
	assert.equal(alert.title, 'New order #ABC234')
	assert.match(
		alert.body,
		/Bushwick \(December run\)\n3 items, est\. ~\$90\.25\nDeposit \$25\.00 paid/,
	)
	assert.ok(!/Pat|example\.com|Maria/.test(alert.title + alert.body))
	assert.ok(/^[\x20-\x7e]*$/.test(alert.title), 'the title is ASCII (it travels in a header)')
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
