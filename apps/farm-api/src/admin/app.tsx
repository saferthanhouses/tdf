/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// The farm admin: runs, stops and opening ordering. Served by admin.ts on its own port, in its own
// container on a private network with the Tailscale sidecar, so it's reachable only from the tailnet
// (see infra/platform/compose.yaml). There is no login: Tailscale is the access control.
import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'
import type { Child } from 'hono/jsx'
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import { buildSnapshot, SNAPSHOT_TYPES } from '../menu/snapshot.js'
import { addStop, createRun, deleteStop, getRun, listRuns, moveStop, openRun, RunError, updateRun, updateStop } from '../runs.js'
import { squareClient, SquareError } from '../square/client.js'
import { fromNyInput } from '../time.js'
import { listRunOrders } from '../orders/order.service.js'
import type { SquareSettings } from './config.js'
import { OrdersPage } from './orders.view.js'
import { Layout, MenuPreviewPage, MessagePage, RunPage, RunsPage, StopEditPage } from './views.js'

export interface AdminDeps {
	db: Kysely<Database>
	square: SquareSettings
	defaultDepositCents?: number
	// Injected by tests; defaults to the Square API with the configured token.
	listCatalog?: (types: string[]) => Promise<unknown[]>
	now?: () => Date
}

// Tailscale serve adds the tailnet user's login; shown in the header and the log.
const userOf = (c: Context) => c.req.header('tailscale-user-login')

function page(c: Context, title: string, body: Child, status: 200 | 404 | 422 | 502 = 200) {
	const notice = c.req.query('notice')
	const error = c.req.query('error')
	return c.html(
		<Layout title={title} user={userOf(c)} notice={notice} error={error}>
			{body}
		</Layout>,
		status,
	)
}

// After a POST: back to a page, with a notice or an error to show.
const back = (c: Context, path: string, message: { notice?: string; error?: string } = {}) => {
	const query = new URLSearchParams(message as Record<string, string>).toString()
	return c.redirect(query ? `${path}?${query}` : path, 303)
}

function dollarsToCents(value: string) {
	const n = Number(value.replace(/[$,\s]/g, ''))
	if (!value.trim() || !Number.isFinite(n)) throw new RunError('Enter the deposit in dollars, e.g. 25')
	return Math.round(n * 100)
}

function nyTime(value: string, label: string) {
	const date = fromNyInput(value)
	if (!date) throw new RunError(`Enter the ${label} as a date and time`)
	return date
}

// A short hash of the menu, so "Open ordering" can tell if Square changed after the preview.
const fingerprintOf = (rows: unknown) => createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16)

export function createAdminApp({ db, square, defaultDepositCents, listCatalog, now = () => new Date() }: AdminDeps) {
	const app = new Hono()

	// Forms only post from these pages. Without this, any site Joe visits while on the tailnet
	// could submit a form to the admin (CSRF). Browsers mark the request's source in
	// Sec-Fetch-Site, which no proxy rewrites; without it, the Origin must match the host, whether
	// Tailscale serve passes the original Host through or sets X-Forwarded-Host.
	app.use(async (c, next) => {
		if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
			const fetchSite = c.req.header('sec-fetch-site')
			let sameSite = fetchSite === 'same-origin'
			if (!fetchSite) {
				try {
					const originHost = new URL(c.req.header('origin') ?? '').host
					sameSite = [c.req.header('host'), c.req.header('x-forwarded-host')].includes(originHost)
				} catch {}
			}
			if (!sameSite) return c.text('Forbidden: this form must be sent from the admin pages', 403)
			console.log(`admin: ${userOf(c) ?? 'unknown user'} ${c.req.method} ${c.req.path}`)
		}
		return next()
	})

	async function pullSnapshot() {
		if (!square.ok) throw new RunError(`Square isn't set up: missing ${square.missing.join(', ')}`)
		const list = listCatalog ?? squareClient({ token: square.token, environment: square.environment }).listCatalog
		const snapshot = buildSnapshot(await list(SNAPSHOT_TYPES), square.snapshot, now())
		return { ...snapshot, fingerprint: fingerprintOf(snapshot.rows) }
	}

	const runId = (c: Context) => Number(c.req.param('runId'))
	const stopId = (c: Context) => Number(c.req.param('stopId'))
	const form = async (c: Context) => (await c.req.parseBody()) as Record<string, string>

	app.get('/', c => c.redirect('/runs'))

	app.get('/runs', async c => page(c, 'Runs', <RunsPage runs={await listRuns(db)} defaultDepositCents={defaultDepositCents} />))

	app.post('/runs', async c => {
		const f = await form(c)
		try {
			const id = await createRun(db, {
				name: f.name ?? '',
				orderDeadline: nyTime(f.order_deadline ?? '', 'order deadline'),
				depositCents: dollarsToCents(f.deposit ?? ''),
			})
			return back(c, `/runs/${id}`, { notice: 'Draft run created. Add its stops, then open ordering.' })
		} catch (err) {
			if (err instanceof RunError) return back(c, '/runs', { error: err.message })
			throw err
		}
	})

	app.get('/runs/:runId', async c => {
		const run = await getRun(db, runId(c))
		if (!run) return page(c, 'Not found', <MessagePage heading="No such run" message="" back="/runs" />, 404)
		return page(c, run.name, <RunPage run={run} stops={run.stops} menu={run.menu} orderCount={run.orderCount} />)
	})

	// Every change to a run or stop: apply it, then back to the run page with the outcome.
	const change = (action: (c: Context, f: Record<string, string>) => Promise<unknown>, notice: string) => async (c: Context) => {
		const f = await form(c)
		try {
			await action(c, f)
			return back(c, `/runs/${runId(c)}`, { notice })
		} catch (err) {
			if (err instanceof RunError) return back(c, `/runs/${runId(c)}`, { error: err.message })
			throw err
		}
	}
	const stopInput = (f: Record<string, string>) => ({
		name: f.name ?? '',
		address: f.address ?? '',
		pickupStart: nyTime(f.pickup_start ?? '', 'pickup start'),
		pickupEnd: nyTime(f.pickup_end ?? '', 'pickup end'),
	})

	app.post(
		'/runs/:runId',
		change(
			(c, f) =>
				updateRun(db, runId(c), {
					name: f.name ?? '',
					orderDeadline: nyTime(f.order_deadline ?? '', 'order deadline'),
					depositCents: dollarsToCents(f.deposit ?? ''),
				}),
			'Run saved.',
		),
	)
	app.post('/runs/:runId/stops', change((c, f) => addStop(db, runId(c), stopInput(f)), 'Stop added.'))
	app.post('/runs/:runId/stops/:stopId', change((c, f) => updateStop(db, runId(c), stopId(c), stopInput(f)), 'Stop saved.'))
	app.post('/runs/:runId/stops/:stopId/delete', change(c => deleteStop(db, runId(c), stopId(c)), 'Stop deleted.'))
	app.post(
		'/runs/:runId/stops/:stopId/move',
		change((c, f) => moveStop(db, runId(c), stopId(c), f.direction === 'up' ? 'up' : 'down'), 'Stops reordered.'),
	)

	app.get('/runs/:runId/stops/:stopId/edit', async c => {
		const run = await getRun(db, runId(c))
		const stop = run?.stops.find(s => s.id === stopId(c))
		if (!run || !stop) return page(c, 'Not found', <MessagePage heading="No such stop" message="" back="/runs" />, 404)
		return page(c, 'Edit stop', <StopEditPage run={run} stop={stop} />)
	})

	app.get('/runs/:runId/orders', async c => {
		const run = await getRun(db, runId(c))
		if (!run) return page(c, 'Not found', <MessagePage heading="No such run" message="" back="/runs" />, 404)
		return page(c, `Orders · ${run.name}`, <OrdersPage run={run} orders={await listRunOrders(db, run.id)} />)
	})

	// Preview: what opening (or refreshing) would put on the menu, and what was left out and why.
	app.get('/runs/:runId/menu', async c => {
		const run = await getRun(db, runId(c))
		if (!run) return page(c, 'Not found', <MessagePage heading="No such run" message="" back="/runs" />, 404)
		try {
			const snapshot = await pullSnapshot()
			return page(c, 'Menu preview', <MenuPreviewPage run={run} rows={snapshot.rows} excluded={snapshot.excluded} fingerprint={snapshot.fingerprint} />)
		} catch (err) {
			if (err instanceof RunError) return back(c, `/runs/${run.id}`, { error: err.message })
			if (err instanceof SquareError) {
				return page(c, 'Square error', <MessagePage heading="Couldn't read the Square catalog" message={err.message} back={`/runs/${run.id}`} />, 502)
			}
			throw err
		}
	})

	// Pulls again and opens with exactly what was previewed; if Square changed in between, shows
	// the preview again instead.
	app.post('/runs/:runId/open', async c => {
		const id = runId(c)
		const f = await form(c)
		try {
			const snapshot = await pullSnapshot()
			if (snapshot.fingerprint !== f.fingerprint) {
				return back(c, `/runs/${id}/menu`, { error: 'The menu changed in Square since this preview. Check it again.' })
			}
			const wasOpen = (await getRun(db, id))?.status === 'open'
			await openRun(db, id, snapshot.rows, now())
			return back(c, `/runs/${id}`, { notice: wasOpen ? 'Menu replaced.' : 'Ordering is open.' })
		} catch (err) {
			if (err instanceof RunError) return back(c, `/runs/${id}`, { error: err.message })
			if (err instanceof SquareError) {
				return page(c, 'Square error', <MessagePage heading="Couldn't read the Square catalog" message={err.message} back={`/runs/${id}`} />, 502)
			}
			throw err
		}
	})

	app.onError((err, c) => {
		console.error(err)
		return page(c, 'Error', <MessagePage heading="Something went wrong" message={err.message} back="/runs" />, 502)
	})

	return app
}
