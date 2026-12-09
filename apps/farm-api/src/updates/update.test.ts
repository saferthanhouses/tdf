import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadUpdateConfig } from './update.config.js'
import { updateForm } from './update.dto.js'
import {
	bodyHtml,
	bodyText,
	FARM_POSTAL_ADDRESS,
	toUpdateEmail,
	updateHtml,
} from './update.mapper.js'

const SITE = 'https://farm.example'
const TOKEN = '11111111-2222-4333-8444-555555555555'
const update = {
	subject: 'Winter deliveries are live',
	heading: 'Order for the January run',
	body: 'Hello!\nWe have **turkey** & ham.\n\n- Pies\n- Eggs\n\nSee [the menu](https://farm.example/order).',
	image_url: 'https://farm.example/images/barn.jpg',
	button_text: 'Order now',
	button_url: 'https://farm.example/order',
}
const form = {
	subject: 'Hi',
	heading: 'Hello',
	body: 'Some news',
	image_url: '',
	button_text: '',
	button_url: '',
	audience: 'subscribers',
}

test('the body: paragraphs, line breaks, bullets, bold and links, all escaped', () => {
	const html = bodyHtml(update.body)
	assert.match(html, /<p[^>]*>Hello!<br>We have <strong>turkey<\/strong> &amp; ham\.<\/p>/)
	assert.match(html, /<ul[^>]*><li[^>]*>Pies<\/li><li[^>]*>Eggs<\/li><\/ul>/)
	assert.match(html, /<a href="https:\/\/farm\.example\/order"[^>]*>the menu<\/a>/)
})

test('nothing typed can add HTML or a non-web link', () => {
	const html = bodyHtml('<script>x</script> [click](javascript:alert(1)) "quoted"')
	assert.doesNotMatch(html, /<script|<a /)
	assert.match(html, /&lt;script&gt;/)
	assert.match(html, /\[click\]\(javascript:alert\(1\)\)/)
	assert.match(html, /&quot;quoted&quot;/)
})

test('the plain-text body spells links out and drops the formatting', () => {
	assert.equal(
		bodyText(update.body),
		'Hello!\nWe have turkey & ham.\n\n* Pies\n* Eggs\n\nSee the menu (https://farm.example/order).',
	)
})

test('the email: logo, photo, heading, button, address and an unsubscribe link with headers', () => {
	const email = toUpdateEmail(update, { email: 'jo@example.com', token: TOKEN, test: false }, SITE)
	assert.equal(email.to, 'jo@example.com')
	assert.equal(email.subject, 'Winter deliveries are live')
	assert.match(email.html, /src="https:\/\/farm\.example\/images\/logo-full\.png"/)
	assert.match(email.html, /<img src="https:\/\/farm\.example\/images\/barn\.jpg"/)
	assert.match(email.html, /<h1[^>]*>Order for the January run<\/h1>/)
	assert.match(email.html, /<a href="https:\/\/farm\.example\/order"[^>]*>Order now<\/a>/)
	assert.ok(email.html.includes(FARM_POSTAL_ADDRESS))
	assert.ok(email.html.includes(`href="${SITE}/unsubscribe?token=${TOKEN}"`))
	assert.match(email.text, /^Order for the January run\n\nHello!/)
	assert.match(email.text, /Order now: https:\/\/farm\.example\/order/)
	assert.match(email.text, new RegExp(`Unsubscribe: ${SITE}/unsubscribe\\?token=${TOKEN}$`))
	assert.deepEqual(email.headers, {
		'List-Unsubscribe': `<${SITE}/api/unsubscribe?token=${TOKEN}>`,
		'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
	})
})

test('a test send says so on the subject', () => {
	const email = toUpdateEmail(
		update,
		{ email: 'owner@example.com', token: TOKEN, test: true },
		SITE,
	)
	assert.equal(email.subject, '[Test] Winter deliveries are live')
})

test('without a photo or button, neither is drawn; without a site, the name stands in for the logo', () => {
	const plain = { ...update, image_url: null, button_text: null, button_url: null }
	const html = updateHtml(plain, { siteUrl: null, unsubscribeUrl: '#' })
	assert.doesNotMatch(html, /<img/)
	assert.doesNotMatch(html, /Order now/)
	assert.match(html, /<span[^>]*>Thistledown Farm<\/span>/)
})

test('the form: trimmed, empty optional fields are null, and it says what is wrong', () => {
	const ok = updateForm.parse({ ...form, subject: '  Hi  ' })
	assert.equal(ok.subject, 'Hi')
	assert.equal(ok.image_url, null)
	assert.equal(ok.button_text, null)

	const message = (fields: object) =>
		updateForm.safeParse({ ...form, ...fields }).error?.issues[0]?.message
	assert.equal(message({ subject: ' ' }), 'Give it a subject')
	assert.equal(message({ body: '' }), 'Write the message')
	assert.equal(
		message({ image_url: 'javascript:alert(1)' }),
		'Links must be full web addresses, starting https://',
	)
	assert.equal(message({ button_text: 'Order' }), 'A button needs both its text and its link')
	assert.equal(message({ audience: 'nobody' }), 'Choose who it goes to')
})

test('SITE_URL: optional, trailing slash dropped, must be a site address', () => {
	assert.deepEqual(loadUpdateConfig({}), { missing: ['SITE_URL'] })
	assert.deepEqual(loadUpdateConfig({ SITE_URL: 'https://farm.example/' }), { siteUrl: SITE })
	assert.throws(() => loadUpdateConfig({ SITE_URL: 'farm.example' }), /SITE_URL must be/)
})
