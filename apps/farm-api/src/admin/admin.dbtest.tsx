/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// The admin over HTTP against a real (throwaway) database, with the snapshot fixture as Square.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { useTestDatabase } from '../testing/database.js'
import { createAdminApp } from './app.js'

const db = useTestDatabase()
const fixture = JSON.parse(readFileSync(new URL('../menu/fixtures/catalog.json', import.meta.url), 'utf8')).objects
let catalog: unknown[] = fixture
const square = {
	ok: true as const,
	token: 'unused',
	environment: 'sandbox' as const,
	snapshot: { locationId: 'ONLINE', orderableAttributeId: 'ORDERABLE_DEF', maxQtyAttributeId: 'MAXQTY_DEF', avgWeightAttributeId: 'AVGWT_DEF' },
}
const now = () => new Date('2026-12-05T12:00:00Z')
const app = () => createAdminApp({ db: db(), square, listCatalog: async () => catalog, now, defaultDepositCents: 2500 })

const HOST = 'farm-admin.tailnet.ts.net'
const get = (path: string) => app().request(`http://${HOST}${path}`, { headers: { host: HOST, 'tailscale-user-login': 'joe@example.com' } })
const post = (path: string, fields: Record<string, string>) =>
	app().request(`http://${HOST}${path}`, {
		method: 'POST',
		body: new URLSearchParams(fields),
		headers: { host: HOST, origin: `https://${HOST}` },
	})
const location = (res: Response) => res.headers.get('location') ?? ''
// The ?error= message on a redirect, decoded as a browser would.
const errorOf = (res: Response) => new URL(location(res), 'http://x').searchParams.get('error')
const text = async (res: Response) => (await res.text()).replace(/\s+/g, ' ')

async function newRunWithStop() {
	const created = await post('/runs', { name: 'January run', order_deadline: '2026-12-10T20:00', deposit: '25' })
	assert.equal(created.status, 303)
	const runPath = location(created).split('?')[0]!
	const stop = await post(`${runPath}/stops`, {
		name: 'Bushwick',
		address: 'Maria Hernandez Park',
		pickup_start: '2026-12-12T10:00',
		pickup_end: '2026-12-12T12:00',
	})
	assert.match(location(stop), /notice=Stop\+added/)
	return runPath
}

test('runs list pre-fills the default deposit and shows the Tailscale user', async () => {
	const html = await text(await get('/runs'))
	assert.match(html, /name="deposit"[^>]*value="25.00"/)
	assert.match(html, /joe@example\.com/)
})

test('create a run in New York time, add a stop, see them on the run page', async () => {
	const runPath = await newRunWithStop()
	const html = await text(await get(runPath))
	assert.match(html, /January run <span class="status">draft<\/span>/)
	assert.match(html, /Order by <strong>Thu, Dec 10, 8:00 PM<\/strong>/)
	assert.match(html, /deposit and minimum \$25\.00/)
	assert.match(html, /Bushwick.*Maria Hernandez Park.*Sat, Dec 12, 10:00 AM – 12:00 PM/)
	const runId = Number(runPath.split('/').pop())
	const run = await db().selectFrom('delivery_runs').selectAll().where('id', '=', runId).executeTakeFirstOrThrow()
	assert.equal(run.order_deadline.toISOString(), '2026-12-11T01:00:00.000Z') // 8pm EST
})

test('stop instructions: entered in the form, shown under the address, kept on edit', async () => {
	const runPath = await newRunWithStop()
	const stopId = /stops\/(\d+)\/edit/.exec(await (await get(runPath)).text())![1]!
	const saved = await post(`${runPath}/stops/${stopId}`, {
		name: 'Bushwick',
		address: 'Maria Hernandez Park',
		instructions: 'North gate <b>\r\nWhite van',
		pickup_start: '2026-12-12T10:00',
		pickup_end: '2026-12-12T12:00',
	})
	assert.match(location(saved), /notice=Stop\+saved/)
	const page = await (await get(runPath)).text()
	assert.ok(page.includes('<div class="muted lines">North gate &lt;b&gt;\nWhite van</div>'), page)
	const edit = await (await get(`${runPath}/stops/${stopId}/edit`)).text()
	assert.match(edit, /<textarea name="instructions"[^>]*>North gate &lt;b&gt;\nWhite van<\/textarea>/)
})

test('bad input comes back as a message, not an error page', async () => {
	const res = await post('/runs', { name: 'X', order_deadline: 'soon', deposit: '25' })
	assert.equal(res.status, 303)
	assert.equal(errorOf(res), 'Enter the order deadline as a date and time')
	const runPath = await newRunWithStop()
	const stop = await post(`${runPath}/stops`, { name: 'A', address: 'B', pickup_start: '2026-12-12T12:00', pickup_end: '2026-12-12T10:00' })
	assert.equal(errorOf(stop), 'The pickup window must end after it starts')
})

test('preview lists the menu and the excluded variations with reasons', async () => {
	const runPath = await newRunWithStop()
	const html = await text(await get(`${runPath}/menu`))
	assert.match(html, /<strong>6<\/strong> variations on the menu/)
	assert.match(html, /Leg of Lamb.*Bone-in.*~\$65\.25 \(about 4\.5 lb at \$14\.50\/lb\)/)
	assert.match(html, /Pork Shoulder<\/td><td>Per lb<\/td><td>Priced by the pound but has no average weight/)
	assert.match(html, /Pekin Duck<\/td><td>Whole<\/td><td>Not available at the Online orders location/)
	assert.match(html, /Open ordering with this menu/)
})

test('opening with the previewed fingerprint opens the run with that menu', async () => {
	const runPath = await newRunWithStop()
	const preview = await (await get(`${runPath}/menu`)).text()
	const fingerprint = /name="fingerprint" value="([0-9a-f]+)"/.exec(preview)![1]!
	const res = await post(`${runPath}/open`, { fingerprint })
	assert.match(location(res), /notice=Ordering\+is\+open/)
	const html = await text(await get(runPath))
	assert.match(html, /<span class="status">open<\/span>/)
	assert.match(html, /Refresh the menu from Square/)
	assert.match(html, /Duck eggs.*sold out/)
})

test('if Square changed after the preview, opening sends you back to the preview', async () => {
	const runPath = await newRunWithStop()
	const preview = await (await get(`${runPath}/menu`)).text()
	const fingerprint = /name="fingerprint" value="([0-9a-f]+)"/.exec(preview)![1]!
	catalog = fixture.filter((o: { id: string }) => o.id !== 'BROTH')
	try {
		const res = await post(`${runPath}/open`, { fingerprint })
		assert.equal(location(res).split('?')[0], `${runPath}/menu`)
		assert.match(location(res), /changed\+in\+Square/)
		assert.match(await text(await get(runPath)), /<span class="status">draft<\/span>/)
	} finally {
		catalog = fixture
	}
})

test('once an open run has an order, the run page says the menu is frozen and refresh is refused', async () => {
	const runPath = await newRunWithStop()
	const fingerprint = /name="fingerprint" value="([0-9a-f]+)"/.exec(await (await get(`${runPath}/menu`)).text())![1]!
	await post(`${runPath}/open`, { fingerprint })
	const runId = Number(runPath.split('/').pop())
	const stop = await db().selectFrom('stops').select('id').where('run_id', '=', runId).executeTakeFirstOrThrow()
	await db()
		.insertInto('orders')
		.values({ short_code: `F${runId}`, run_id: runId, stop_id: stop.id, name: 'A', email: 'a@example.com', phone: '555', est_total_cents: 3000, deposit_cents: 2500 })
		.execute()
	assert.match(await text(await get(runPath)), /Frozen: this run has 1 order\./)
	const res = await post(`${runPath}/open`, { fingerprint })
	assert.match(location(res), /error=This\+run\+already\+has\+orders/)
})

test('an open run can be edited; with orders the deposit is locked and the stop shows its count', async () => {
	const runPath = await newRunWithStop()
	const fingerprint = /name="fingerprint" value="([0-9a-f]+)"/.exec(await (await get(`${runPath}/menu`)).text())![1]!
	await post(`${runPath}/open`, { fingerprint })
	const saved = await post(runPath, { name: 'Renamed', order_deadline: '2026-12-11T20:00', deposit: '25' })
	assert.match(location(saved), /notice=Run\+saved/)
	let page = await text(await get(runPath))
	assert.ok(page.includes('Renamed') && page.includes('Ordering is open: changes show on the order page'))

	const runId = Number(runPath.split('/').pop())
	const stop = await db().selectFrom('stops').select('id').where('run_id', '=', runId).executeTakeFirstOrThrow()
	await db()
		.insertInto('orders')
		.values({ short_code: `E${runId}`, run_id: runId, stop_id: stop.id, name: 'A', email: 'a@example.com', phone: '555', est_total_cents: 3000, deposit_cents: 2500 })
		.execute()
	page = await text(await get(runPath))
	assert.match(page, /name="deposit"[^>]*readonly/)
	assert.ok(page.includes('can&#39;t change: customers have paid it'))
	assert.ok(!page.includes(`action="${runPath}/stops/${stop.id}/delete"`), 'a stop with orders has no Delete')
	const edit = await text(await get(`${runPath}/stops/${stop.id}/edit`))
	assert.ok(edit.includes('1 order for this stop. Those customers aren&#39;t told'))
	const refused = await post(runPath, { name: 'Renamed', order_deadline: '2026-12-11T20:00', deposit: '30' })
	assert.match(errorOf(refused) ?? '', /deposit can't change/)
})
