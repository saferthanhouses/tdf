/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// The admin's farm update pages over HTTP against a real (throwaway) database.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { subscribe } from '../subscribers/subscriber.service.js'
import { useTestDatabase } from '../testing/database.js'
import { createAdminApp } from './app.js'

const db = useTestDatabase()
const now = () => new Date('2026-12-08T15:00:00Z')
const square = { ok: false as const, missing: ['SQUARE_ACCESS_TOKEN'] }
const app = () => createAdminApp({ db: db(), square, now, siteUrl: 'https://farm.example' })

const HOST = 'farm-admin.tailnet.ts.net'
const get = (path: string) => app().request(`http://${HOST}${path}`, { headers: { host: HOST } })
const post = (path: string, fields: Record<string, string> = {}) =>
	app().request(`http://${HOST}${path}`, {
		method: 'POST',
		body: new URLSearchParams(fields),
		headers: { host: HOST, origin: `https://${HOST}` },
	})
const location = (res: Response) => res.headers.get('location') ?? ''
const query = (res: Response, key: string) =>
	new URL(location(res), 'http://x').searchParams.get(key)
const text = async (res: Response) => (await res.text()).replace(/\s+/g, ' ')

const fields = {
	subject: 'Winter deliveries',
	heading: 'Order for January',
	body: 'Hello **all**',
	image_url: '',
	button_text: 'Order now',
	button_url: 'https://farm.example/order',
	audience: 'subscribers',
}

beforeEach(async () => {
	await db().deleteFrom('farm_updates').execute()
	await db().deleteFrom('subscriber').execute()
	await subscribe(db(), { email: 'a@example.com', source: '/' })
	await subscribe(db(), { email: 'b@example.com', source: '/markets' })
})

async function newDraft() {
	const res = await post('/updates', fields)
	assert.equal(res.status, 303)
	return location(res).split('?')[0]!
}

test('the header links to farm updates and the audience', async () => {
	const html = await text(await get('/updates'))
	assert.match(html, /<a href="\/updates">Farm updates<\/a>/)
	assert.match(html, /<a href="\/audience">Audience<\/a>/)
	assert.match(html, /No updates yet/)
})

test('the new update form counts each audience', async () => {
	const html = await text(await get('/updates/new'))
	assert.match(html, /Farm updates subscribers <span class="muted">\(2 people\)<\/span>/)
	assert.match(html, /Past customers <span class="muted">\(0 people\)<\/span>/)
})

test('a draft that fails a check comes back with what was typed and what to fix', async () => {
	const res = await post('/updates', { ...fields, button_url: '' })
	assert.equal(res.status, 422)
	const html = await text(res)
	assert.match(html, /A button needs both its text and its link/)
	assert.match(html, /<textarea name="body"[^>]*>Hello \*\*all\*\*<\/textarea>/)
	assert.equal((await db().selectFrom('farm_updates').select('id').execute()).length, 0)
})

test('a saved draft shows a sandboxed preview of the email', async () => {
	const path = await newDraft()
	const html = await text(await get(path))
	assert.match(html, /Winter deliveries <span class="status">draft<\/span>/)
	assert.match(
		html,
		/<iframe class="preview" title="Email preview" sandbox="allow-same-origin" srcdoc="/,
	)
	assert.match(html, /Hello &lt;strong&gt;all&lt;\/strong&gt;/) // the email's HTML, escaped into srcdoc
	assert.match(html, /Yes, send it to 2 people/)
})

test('sending needs the box ticked; then it is scheduled for now and locked', async () => {
	const path = await newDraft()
	const unconfirmed = await post(`${path}/send`)
	assert.equal(query(unconfirmed, 'error'), 'Tick the box to confirm sending it')

	const sent = await post(`${path}/send`, { confirm: 'yes' })
	assert.match(query(sent, 'notice') ?? '', /^Sending now/)
	const update = await db().selectFrom('farm_updates').selectAll().executeTakeFirstOrThrow()
	assert.equal(update.status, 'scheduled')
	assert.deepEqual(update.send_at, now())

	const edit = await post(path, { ...fields, subject: 'Changed' })
	assert.match(query(edit, 'error') ?? '', /can't be changed/)
})

test('schedule in New York time, then unschedule to edit again', async () => {
	const path = await newDraft()
	const scheduled = await post(`${path}/schedule`, { send_at: '2026-12-10T08:30' })
	assert.equal(query(scheduled, 'notice'), 'Scheduled for Thu, Dec 10, 8:30 AM.')
	const html = await text(await get(path))
	assert.match(
		html,
		/Goes to 2 people \(as the list stands now\) at <strong>Thu, Dec 10, 8:30 AM<\/strong>/,
	)

	const back = await post(`${path}/unschedule`)
	assert.equal(query(back, 'notice'), 'Unscheduled: it is a draft again.')
})

test('the audience page filters by type, and downloads as CSV', async () => {
	await db()
		.updateTable('subscriber')
		.set({ unsubscribed_at: now() })
		.where('email', '=', 'b@example.com')
		.execute()
	const html = await text(await get('/audience?filter=unsubscribed'))
	assert.match(
		html,
		/<a href="\/audience\?filter=unsubscribed" aria-current="page">Unsubscribed \(1\)<\/a>/,
	)
	assert.match(html, /<td>b@example\.com<\/td>/)
	assert.doesNotMatch(html, /a@example\.com/)

	const csv = await get('/audience.csv?filter=subscribers')
	assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8')
	const lines = (await csv.text()).trim().split('\r\n')
	assert.equal(
		lines[0],
		'email,subscriber,customer,unsubscribed,source,subscribed_at,orders,last_order_at',
	)
	assert.equal(lines.length, 2)
	assert.match(lines[1]!, /^"a@example\.com","true","false","false","\/",/)
})

test('a draft can be deleted', async () => {
	const path = await newDraft()
	const res = await post(`${path}/delete`)
	assert.equal(location(res), '/updates?notice=Draft+deleted.')
	assert.equal((await get(path)).status, 404)
})
