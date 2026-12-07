/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// The admin's run routes: runs, their stops, the menu preview and opening ordering. HTTP only:
// validate the form, call the service, and send the admin back with the outcome.
import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'
import type { Kysely } from 'kysely'
import type { z } from 'zod'
import type { SquareSettings } from '../admin/config.js'
import { back, form, notFound, page } from '../admin/http.js'
import { OrdersPage } from '../admin/orders.view.js'
import { PickListPage } from '../admin/pick-list.view.js'
import { MenuPreviewPage, MessagePage, RunPage, RunsPage, StopEditPage } from '../admin/views.js'
import type { Database } from '../database.js'
import { buildSnapshot, SNAPSHOT_TYPES } from '../menu/snapshot.js'
import { loadPickList } from '../notifications/notification.service.js'
import { listRunOrders } from '../orders/order.service.js'
import { squareClient, SquareError } from '../square/client.js'
import { moveForm, runForm, stopForm } from './run.dto.js'
import {
	addStop,
	closeRun,
	createRun,
	deleteStop,
	getRun,
	listRuns,
	moveStop,
	openRun,
	RunError,
	updateRun,
	updateStop,
} from './run.service.js'

const NO_RUN = 'No such run'
const NO_STOP = 'No such stop'
const SQUARE_READ_FAILED = "Couldn't read the Square catalog"
const MENU_CHANGED = 'The menu changed in Square since this preview. Check it again.'
const CLOSED = 'Ordering closed. The pick list is on its way by email.'
const CREATED = 'Draft run created. Add its stops, then open ordering.'

export interface RunRoutesDeps {
	db: Kysely<Database>
	square: SquareSettings
	defaultDepositCents?: number
	// Injected by tests; defaults to the Square API with the configured token.
	listCatalog?: (types: string[]) => Promise<unknown[]>
	now: () => Date
}

// A short hash of the menu, so "Open ordering" can tell if Square changed after the preview.
const fingerprintOf = (rows: unknown) =>
	createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16)

// The form against its schema; a bad field is a RunError, shown like any broken rule.
function parse<S extends z.ZodType>(schema: S, fields: Record<string, string>): z.output<S> {
	const parsed = schema.safeParse(fields)
	if (!parsed.success) throw new RunError(parsed.error.issues[0]?.message ?? 'Check the form')
	return parsed.data
}

export function runRoutes({ db, square, defaultDepositCents, listCatalog, now }: RunRoutesDeps) {
	const routes = new Hono()
	const runId = (c: Context) => Number(c.req.param('runId'))
	const stopId = (c: Context) => Number(c.req.param('stopId'))

	async function pullSnapshot() {
		if (!square.ok) throw new RunError(`Square isn't set up: missing ${square.missing.join(', ')}`)
		const list =
			listCatalog ??
			squareClient({ token: square.token, environment: square.environment }).listCatalog
		const snapshot = buildSnapshot(await list(SNAPSHOT_TYPES), square.snapshot, now())
		return { ...snapshot, fingerprint: fingerprintOf(snapshot.rows) }
	}

	const squareFailed = (c: Context, err: SquareError, backTo: string) =>
		page(
			c,
			'Square error',
			<MessagePage heading={SQUARE_READ_FAILED} message={err.message} back={backTo} />,
			502,
		)

	routes.get('/runs', async c =>
		page(
			c,
			'Runs',
			<RunsPage runs={await listRuns(db)} defaultDepositCents={defaultDepositCents} />,
		),
	)

	routes.post('/runs', async c => {
		try {
			const id = await createRun(db, parse(runForm, await form(c)))
			return back(c, `/runs/${id}`, { notice: CREATED })
		} catch (err) {
			if (err instanceof RunError) return back(c, '/runs', { error: err.message })
			throw err
		}
	})

	routes.get('/runs/:runId', async c => {
		const run = await getRun(db, runId(c))
		if (!run) return notFound(c, NO_RUN)
		return page(c, run.name, <RunPage run={run} />)
	})

	// Every change to a run or stop: apply it, then back to the run page with the outcome.
	const change =
		(action: (c: Context, f: Record<string, string>) => Promise<unknown>, notice: string) =>
		async (c: Context) => {
			try {
				await action(c, await form(c))
				return back(c, `/runs/${runId(c)}`, { notice })
			} catch (err) {
				if (err instanceof RunError) return back(c, `/runs/${runId(c)}`, { error: err.message })
				throw err
			}
		}

	routes.post(
		'/runs/:runId',
		change((c, f) => updateRun(db, runId(c), parse(runForm, f), now()), 'Run saved.'),
	)
	routes.post(
		'/runs/:runId/stops',
		change((c, f) => addStop(db, runId(c), parse(stopForm, f)), 'Stop added.'),
	)
	routes.post(
		'/runs/:runId/stops/:stopId',
		change((c, f) => updateStop(db, runId(c), stopId(c), parse(stopForm, f)), 'Stop saved.'),
	)
	routes.post(
		'/runs/:runId/stops/:stopId/delete',
		change(c => deleteStop(db, runId(c), stopId(c)), 'Stop deleted.'),
	)
	routes.post(
		'/runs/:runId/stops/:stopId/move',
		change(
			(c, f) => moveStop(db, runId(c), stopId(c), parse(moveForm, f).direction),
			'Stops reordered.',
		),
	)

	routes.post(
		'/runs/:runId/close',
		change(c => closeRun(db, runId(c), now()), CLOSED),
	)

	routes.get('/runs/:runId/pick-list', async c => {
		const run = await getRun(db, runId(c))
		if (!run) return notFound(c, NO_RUN)
		const list = await loadPickList(db, run.id)
		return page(c, `Pick list · ${run.name}`, <PickListPage list={list} status={run.status} />)
	})

	routes.get('/runs/:runId/stops/:stopId/edit', async c => {
		const run = await getRun(db, runId(c))
		const stop = run?.stops.find(s => s.id === stopId(c))
		if (!run || !stop) return notFound(c, NO_STOP)
		return page(c, 'Edit stop', <StopEditPage run={run} stop={stop} />)
	})

	routes.get('/runs/:runId/orders', async c => {
		const run = await getRun(db, runId(c))
		if (!run) return notFound(c, NO_RUN)
		const orders = await listRunOrders(db, run.id)
		return page(c, `Orders · ${run.name}`, <OrdersPage run={run} orders={orders} />)
	})

	// Preview: what opening (or refreshing) would put on the menu, and what was left out and why.
	routes.get('/runs/:runId/menu', async c => {
		const run = await getRun(db, runId(c))
		if (!run) return notFound(c, NO_RUN)
		try {
			const snapshot = await pullSnapshot()
			return page(
				c,
				'Menu preview',
				<MenuPreviewPage
					run={run}
					rows={snapshot.rows}
					excluded={snapshot.excluded}
					fingerprint={snapshot.fingerprint}
				/>,
			)
		} catch (err) {
			if (err instanceof RunError) return back(c, `/runs/${run.id}`, { error: err.message })
			if (err instanceof SquareError) return squareFailed(c, err, `/runs/${run.id}`)
			throw err
		}
	})

	// Pulls again and opens with exactly what was previewed; if Square changed in between, shows
	// the preview again instead.
	routes.post('/runs/:runId/open', async c => {
		const id = runId(c)
		const f = await form(c)
		try {
			const snapshot = await pullSnapshot()
			if (snapshot.fingerprint !== f.fingerprint) {
				return back(c, `/runs/${id}/menu`, { error: MENU_CHANGED })
			}
			const wasOpen = (await getRun(db, id))?.status === 'open'
			await openRun(db, id, snapshot.rows, now())
			const notice = wasOpen ? 'Menu replaced.' : 'Ordering is open.'
			return back(c, `/runs/${id}`, { notice })
		} catch (err) {
			if (err instanceof RunError) return back(c, `/runs/${id}`, { error: err.message })
			if (err instanceof SquareError) return squareFailed(c, err, `/runs/${id}`)
			throw err
		}
	})

	return routes
}
