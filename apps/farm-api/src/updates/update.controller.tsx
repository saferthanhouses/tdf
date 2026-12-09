/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// The admin's farm update routes: writing, testing, sending and scheduling updates, and the
// audience page. HTTP only: validate the form, call the service, and send the admin back.
import { Hono, type Context } from 'hono'
import type { Kysely } from 'kysely'
import { back, form, notFound, page } from '../admin/http.js'
import {
	AudiencePage,
	NewUpdatePage,
	UpdatePage,
	UpdatesPage,
	type Draft,
} from '../admin/updates.view.js'
import type { Database } from '../database.js'
import { formatNy } from '../time.js'
import { CONTACT_FILTERS, scheduleForm, updateForm, type ContactFilter } from './update.dto.js'
import {
	countAudiences,
	createDraft,
	deleteDraft,
	getUpdate,
	listContacts,
	listUpdates,
	saveDraft,
	schedule,
	sendTest,
	stop,
	unschedule,
	UpdateError,
} from './update.service.js'

const NO_UPDATE = 'No such update'
const CHECK_FORM = 'Check the form'
const SAVED = 'Saved. The preview shows it as it will look.'
const TEST_QUEUED = "Test on its way to you: it'll arrive within a minute."
const SENDING = "Sending now. It goes out over a few minutes; refresh to see how it's going."
const CONFIRM_SEND = 'Tick the box to confirm sending it'
const UNSCHEDULED = 'Unscheduled: it is a draft again.'
const STOPPED = 'Stopped. Nobody else will get it.'
const DELETED = 'Draft deleted.'
const CSV_COLUMNS = [
	'email',
	'subscriber',
	'customer',
	'unsubscribed',
	'source',
	'subscribed_at',
	'orders',
	'last_order_at',
]

export interface UpdateRoutesDeps {
	db: Kysely<Database>
	// The farm website, for the preview's logo. Null: the preview has none.
	siteUrl: string | null
	now: () => Date
}

const isFilter = (value: string | undefined): value is ContactFilter =>
	(CONTACT_FILTERS as readonly string[]).includes(value ?? '')

// A spreadsheet cell: quoted, and never read as a formula
function csvCell(value: string | number | boolean | null) {
	const text = value === null ? '' : String(value)
	const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text
	return `"${safe.replace(/"/g, '""')}"`
}

export function updateRoutes({ db, siteUrl, now }: UpdateRoutesDeps) {
	const routes = new Hono()
	const updateId = (c: Context) => Number(c.req.param('id'))
	const path = (id: number) => `/updates/${id}`

	// Runs a change and sends the admin back to the update, with the outcome
	async function act(c: Context, run: (id: number) => Promise<string>, after?: string) {
		const id = updateId(c)
		try {
			return back(c, after ?? path(id), { notice: await run(id) })
		} catch (err) {
			if (err instanceof UpdateError) return back(c, path(id), { error: err.message })
			throw err
		}
	}

	routes.get('/updates', async c =>
		page(c, 'Farm updates', <UpdatesPage updates={await listUpdates(db)} />),
	)

	routes.get('/updates/new', async c =>
		page(c, 'New update', <NewUpdatePage draft={{}} sizes={await countAudiences(db)} />),
	)

	routes.post('/updates', async c => {
		const fields = await form(c)
		const parsed = updateForm.safeParse(fields)
		if (!parsed.success) {
			const error = parsed.error.issues[0]?.message ?? CHECK_FORM
			const body = <NewUpdatePage draft={fields as Draft} sizes={await countAudiences(db)} />
			return page(c, 'New update', body, 422, error)
		}
		const id = await createDraft(db, parsed.data)
		return back(c, path(id), { notice: SAVED })
	})

	routes.get('/updates/:id{[0-9]+}', async c => {
		const detail = await getUpdate(db, updateId(c))
		if (!detail) return notFound(c, NO_UPDATE)
		const title = detail.update.subject
		return page(c, title, <UpdatePage detail={detail} siteUrl={siteUrl} now={now()} />)
	})

	routes.post('/updates/:id{[0-9]+}', async c => {
		const id = updateId(c)
		const fields = await form(c)
		const parsed = updateForm.safeParse(fields)
		if (!parsed.success) {
			const detail = await getUpdate(db, id)
			if (!detail) return notFound(c, NO_UPDATE)
			const error = parsed.error.issues[0]?.message ?? CHECK_FORM
			const body = (
				<UpdatePage detail={detail} siteUrl={siteUrl} now={now()} draft={fields as Draft} />
			)
			return page(c, detail.update.subject, body, 422, error)
		}
		return act(c, async () => {
			await saveDraft(db, id, parsed.data, now())
			return SAVED
		})
	})

	routes.post('/updates/:id{[0-9]+}/test', c =>
		act(c, async id => {
			await sendTest(db, id, now())
			return TEST_QUEUED
		}),
	)

	routes.post('/updates/:id{[0-9]+}/send', async c => {
		if ((await form(c)).confirm !== 'yes')
			return back(c, path(updateId(c)), { error: CONFIRM_SEND })
		return act(c, async id => {
			await schedule(db, id, undefined, now())
			return SENDING
		})
	})

	routes.post('/updates/:id{[0-9]+}/schedule', async c => {
		const parsed = scheduleForm.safeParse(await form(c))
		return act(c, async id => {
			if (!parsed.success) throw new UpdateError(parsed.error.issues[0]?.message ?? CHECK_FORM)
			const at = await schedule(db, id, parsed.data.send_at, now())
			return `Scheduled for ${formatNy(at)}.`
		})
	})

	routes.post('/updates/:id{[0-9]+}/unschedule', c =>
		act(c, async id => {
			await unschedule(db, id, now())
			return UNSCHEDULED
		}),
	)

	routes.post('/updates/:id{[0-9]+}/stop', c =>
		act(c, async id => {
			await stop(db, id, now())
			return STOPPED
		}),
	)

	routes.post('/updates/:id{[0-9]+}/delete', c =>
		act(
			c,
			async id => {
				await deleteDraft(db, id)
				return DELETED
			},
			'/updates',
		),
	)

	routes.get('/audience', async c => {
		const requested = c.req.query('filter')
		const filter = isFilter(requested) ? requested : 'all'
		const { contacts, counts } = await listContacts(db, filter)
		return page(c, 'Audience', <AudiencePage filter={filter} contacts={contacts} counts={counts} />)
	})

	routes.get('/audience.csv', async c => {
		const requested = c.req.query('filter')
		const filter = isFilter(requested) ? requested : 'all'
		const { contacts } = await listContacts(db, filter)
		const rows = contacts.map(x =>
			[
				x.email,
				x.subscribed,
				x.orders > 0,
				x.unsubscribed,
				x.source,
				x.subscribedAt?.toISOString() ?? null,
				x.orders,
				x.lastOrderAt?.toISOString() ?? null,
			]
				.map(csvCell)
				.join(','),
		)
		const csv = [CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n'
		return c.body(csv, 200, {
			'Content-Type': 'text/csv; charset=utf-8',
			'Content-Disposition': `attachment; filename="farm-emails-${filter}.csv"`,
		})
	})

	return routes
}
