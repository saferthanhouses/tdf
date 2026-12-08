import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../app.js'
import type { EmailMessage, SendResult } from '../notifications/notification.dto.js'
import { RateLimiter } from '../rateLimit.js'
import type { ContactDeps } from './contact.controller.js'
import type { ContactMessage } from './contact.dto.js'
import { toContactEmail } from './contact.mapper.js'
import {
	ContactError,
	NOT_SET_UP_MESSAGE,
	SEND_FAILED_MESSAGE,
	sendContactMessage,
} from './contact.service.js'

const OWNER = 'farm@example.com'
const MESSAGE: ContactMessage = {
	name: 'Pat Doe',
	email: 'pat@example.com',
	message: 'Do you sell half lambs?\nThanks!',
}

// --- Route

function setup(send?: ContactDeps['send'], limiter?: RateLimiter) {
	const sent: ContactMessage[] = []
	const app = createApp({
		subscribe: async () => {},
		unsubscribe: async () => false,
		contact: {
			send: send ?? (async m => void sent.push(m)),
			limiter,
		},
	})
	return { app, sent }
}

const json = (body: unknown) => ({
	method: 'POST',
	body: JSON.stringify(body),
	headers: { 'content-type': 'application/json', accept: 'application/json' },
})
const form = (fields: Record<string, string>) => ({
	method: 'POST',
	body: new URLSearchParams(fields),
})
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error

test('contact: a JSON post sends the trimmed message and answers in JSON', async () => {
	const { app, sent } = setup()
	const res = await app.request(
		'/api/contact',
		json({ name: '  Pat Doe ', email: ' pat@example.com ', message: ' Hello \n' }),
	)
	assert.equal(res.status, 200)
	assert.equal(((await res.json()) as { ok: boolean }).ok, true)
	assert.deepEqual(sent, [{ name: 'Pat Doe', email: 'pat@example.com', message: 'Hello' }])
})

test('contact: a form post without JavaScript lands on the thank-you page', async () => {
	const { app, sent } = setup()
	const res = await app.request('/api/contact', form({ ...MESSAGE }))
	assert.equal(res.status, 303)
	assert.equal(res.headers.get('location'), '/message-sent')
	assert.equal(sent.length, 1)
})

test('contact: missing or invalid fields are refused with a message for the person', async () => {
	const { app, sent } = setup()
	const cases: [Record<string, string>, string][] = [
		[{ email: 'pat@example.com', message: 'Hi' }, 'Please enter your name'],
		[{ name: 'Pat', email: 'not-an-email', message: 'Hi' }, 'Please enter a valid email address'],
		[{ name: 'Pat', message: 'Hi' }, 'Please enter a valid email address'],
		[{ name: 'Pat', email: 'pat@example.com', message: '   ' }, 'Please write a message'],
		[
			{ name: 'Pat', email: 'pat@example.com', message: 'x'.repeat(5001) },
			'Please keep your message under 5000 characters',
		],
	]
	for (const [body, error] of cases) {
		const res = await app.request('/api/contact', json(body))
		assert.equal(res.status, 400, error)
		assert.equal(await errorOf(res), error)
	}
	assert.equal(sent.length, 0)
})

test('contact: a filled-in honeypot looks sent but sends nothing', async () => {
	const { app, sent } = setup()
	const res = await app.request('/api/contact', json({ ...MESSAGE, website: 'http://spam' }))
	assert.equal(res.status, 200)
	assert.equal(sent.length, 0)
})

test('contact: too many messages from one address are refused', async () => {
	const { app, sent } = setup(undefined, new RateLimiter(2, 60_000))
	const statuses = []
	for (let i = 0; i < 3; i++)
		statuses.push((await app.request('/api/contact', json(MESSAGE))).status)
	assert.deepEqual(statuses, [200, 200, 429])
	assert.equal(sent.length, 2)
})

test("contact: when it can't be sent, the person is told to email instead", async () => {
	const { app } = setup(async () => {
		throw new ContactError(502, SEND_FAILED_MESSAGE)
	})
	const res = await app.request('/api/contact', json(MESSAGE))
	assert.equal(res.status, 502)
	assert.equal(await errorOf(res), SEND_FAILED_MESSAGE)
})

test("contact: without the contact form set up, it says it isn't working", async () => {
	const app = createApp({ subscribe: async () => {}, unsubscribe: async () => false })
	const res = await app.request('/api/contact', json(MESSAGE))
	assert.equal(res.status, 503)
	assert.equal(await errorOf(res), NOT_SET_UP_MESSAGE)
})

// --- Service

function fakeSender(result: SendResult = { outcome: 'sent', providerId: 'e1' }) {
	const calls: { message: EmailMessage; key: string }[] = []
	const sendEmail = async (message: EmailMessage, key: string) => {
		calls.push({ message, key })
		return result
	}
	return { sendEmail, calls }
}

test('contact: the email goes to the owner, with replies going to the visitor', async () => {
	const { sendEmail, calls } = fakeSender()
	await sendContactMessage(MESSAGE, { sendEmail, ownerEmail: OWNER })
	assert.equal(calls.length, 1)
	const { message, key } = calls[0]!
	assert.equal(message.to, OWNER)
	assert.equal(message.replyTo, 'pat@example.com')
	assert.equal(message.subject, 'Website message from Pat Doe')
	assert.match(key, /^contact-[0-9a-f]{32}$/)
})

test('contact: the same message twice has the same idempotency key; a different one does not', async () => {
	const { sendEmail, calls } = fakeSender()
	await sendContactMessage(MESSAGE, { sendEmail, ownerEmail: OWNER })
	await sendContactMessage({ ...MESSAGE }, { sendEmail, ownerEmail: OWNER })
	await sendContactMessage({ ...MESSAGE, message: 'Another' }, { sendEmail, ownerEmail: OWNER })
	assert.equal(calls[0]!.key, calls[1]!.key)
	assert.notEqual(calls[0]!.key, calls[2]!.key)
})

test("contact: a send that doesn't go through is a 502; no email setup is a 503", async () => {
	for (const outcome of ['retry', 'rejected'] as const) {
		const { sendEmail } = fakeSender({ outcome, detail: 'Resend HTTP 500' })
		await assert.rejects(
			sendContactMessage(MESSAGE, { sendEmail, ownerEmail: OWNER }),
			(err: unknown) => err instanceof ContactError && err.status === 502,
		)
	}
	await assert.rejects(
		sendContactMessage(MESSAGE, { sendEmail: null, ownerEmail: null }),
		(err: unknown) => err instanceof ContactError && err.status === 503,
	)
})

// --- Email

test('contact email: the message in HTML (escaped, line breaks kept) and in text', () => {
	const email = toContactEmail(
		{ name: 'Pat\n<b>Doe</b>', email: 'pat@example.com', message: '<script>x</script>\nLine 2' },
		OWNER,
	)
	assert.equal(email.subject, 'Website message from Pat <b>Doe</b>')
	assert.ok(email.html.includes('&lt;script&gt;x&lt;/script&gt;<br>Line 2'))
	assert.ok(!email.html.includes('<script>'))
	assert.ok(!email.html.includes('<b>Doe</b>'))
	assert.ok(email.html.includes('<a href="mailto:pat@example.com">pat@example.com</a>'))
	assert.ok(email.text.includes('Pat <b>Doe</b> <pat@example.com> sent a message'))
	assert.ok(email.text.includes('<script>x</script>\nLine 2'))
	assert.ok(email.text.endsWith('Reply to this email to answer them.'))
})
