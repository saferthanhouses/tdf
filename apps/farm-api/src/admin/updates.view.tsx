/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// Farm update emails in the admin: the list, the editor with a preview, and the audience page.
// No client JavaScript: the preview is the saved draft, rendered by the email template.
import type { Selectable } from 'kysely'
import type { FarmUpdateTable, UpdateAudience } from '../database.js'
import {
	AUDIENCE_LABELS,
	AUDIENCES,
	CONTACT_FILTER_LABELS,
	CONTACT_FILTERS,
	MAX_BODY,
	type Contact,
	type ContactFilter,
	type UpdateSummary,
} from '../updates/update.dto.js'
import { PREVIEW_UNSUBSCRIBE_URL, updateHtml } from '../updates/update.mapper.js'
import type { UpdateDetail } from '../updates/update.service.js'
import { formatNy, formatNyDate, toNyInput } from '../time.js'

type Update = Selectable<FarmUpdateTable>
export type Draft = Partial<
	Pick<
		Update,
		'subject' | 'heading' | 'body' | 'image_url' | 'button_text' | 'button_url' | 'audience'
	>
>

const FORMAT_HELP =
	'A blank line starts a new paragraph. Lines starting "- " make a bulleted list. ' +
	'**bold**, and [link text](https://…).'
const IMAGE_HELP = 'Optional: the web address of a photo, e.g. one on the farm site'
const NO_SITE_URL_PREVIEW = "SITE_URL isn't set here, so the preview has no logo."

export const updateStyles = `
.editor { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 1.5rem; align-items: start; }
@media (max-width: 800px) { .editor { grid-template-columns: 1fr; } }
.editor textarea { width: 100%; min-height: 16rem; } .editor input[type=text], .editor input[type=url] { width: 100%; }
.editor label span.field { display: block; min-width: 0; font-weight: 600; font-size: .9rem; }
iframe.preview { width: 100%; height: 70vh; border: 1px solid var(--line); border-radius: 6px; background: #f8f0e3; }
.actions { display: flex; flex-wrap: wrap; gap: .75rem; align-items: center; margin: 1rem 0; }
.filters { display: flex; flex-wrap: wrap; gap: .5rem; margin: 1rem 0; } .filters a { padding: .2rem .6rem; border: 1px solid var(--line); border-radius: 999px; color: inherit; text-decoration: none; }
.filters a[aria-current] { border-color: var(--accent); background: #9a4a1c22; }
.tag { font-size: .8rem; padding: 0 .35rem; border-radius: 4px; border: 1px solid var(--line); margin-right: .25rem; }
`

const people = (n: number) => `${n} ${n === 1 ? 'person' : 'people'}`

function StatusTag(props: { update: Pick<Update, 'status' | 'send_at'> }) {
	const { status, send_at } = props.update
	const when = status === 'scheduled' && send_at ? ` for ${formatNy(send_at)}` : ''
	return (
		<span class="status">
			{status}
			{when}
		</span>
	)
}

export function UpdatesPage(props: { updates: UpdateSummary[] }) {
	return (
		<>
			<h1>Farm updates</h1>
			<p class="muted">
				Emails to subscribers and past customers. Write one, send yourself a test, then send it or
				schedule it.
			</p>
			<p>
				<a class="button" href="/updates/new">
					New update
				</a>{' '}
				<a href="/audience">See who's on the list</a>
			</p>
			{props.updates.length ? (
				<table>
					<thead>
						<tr>
							<th>Subject</th>
							<th>To</th>
							<th>Status</th>
							<th>Sent</th>
						</tr>
					</thead>
					<tbody>
						{props.updates.map(u => (
							<tr>
								<td>
									<a href={`/updates/${u.id}`}>{u.subject}</a>
								</td>
								<td>{AUDIENCE_LABELS[u.audience]}</td>
								<td>
									<StatusTag update={u} />
								</td>
								<td>
									{u.sent}
									{u.pending ? ` (${u.pending} to go)` : ''}
									{u.failed ? <span class="bad"> {u.failed} failed</span> : ''}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p class="muted">No updates yet.</p>
			)}
		</>
	)
}

function AudienceChoice(props: {
	audience?: UpdateAudience
	sizes: Record<UpdateAudience, number>
}) {
	const chosen = props.audience ?? 'subscribers'
	return (
		<fieldset>
			<legend>Send to</legend>
			{AUDIENCES.map(a => (
				<label>
					<input type="radio" name="audience" value={a} checked={a === chosen} />{' '}
					{AUDIENCE_LABELS[a]} <span class="muted">({people(props.sizes[a])})</span>
				</label>
			))}
			<p class="muted">
				Counted now; an update goes to whoever is on the list when it's sent. People who
				unsubscribed are never included. <a href="/audience">See the list</a>
			</p>
		</fieldset>
	)
}

function UpdateFields(props: { draft: Draft; sizes: Record<UpdateAudience, number> }) {
	const d = props.draft
	return (
		<>
			<label>
				<span class="field">Subject</span>
				<input type="text" name="subject" required maxlength={200} value={d.subject ?? ''} />
			</label>
			<label>
				<span class="field">Heading</span>
				<input type="text" name="heading" required maxlength={200} value={d.heading ?? ''} />
			</label>
			<label>
				<span class="field">Photo</span>
				<input
					type="url"
					name="image_url"
					maxlength={1000}
					value={d.image_url ?? ''}
					placeholder="https://"
				/>
				<small class="muted">{IMAGE_HELP}</small>
			</label>
			<label>
				<span class="field">Message</span>
				<textarea name="body" required maxlength={MAX_BODY}>
					{d.body ?? ''}
				</textarea>
				<small class="muted">{FORMAT_HELP}</small>
			</label>
			<label>
				<span class="field">Button text</span>
				<input
					type="text"
					name="button_text"
					maxlength={100}
					value={d.button_text ?? ''}
					placeholder="Order for pickup"
				/>
			</label>
			<label>
				<span class="field">Button link</span>
				<input
					type="url"
					name="button_url"
					maxlength={1000}
					value={d.button_url ?? ''}
					placeholder="https://…/order"
				/>
			</label>
			<AudienceChoice audience={d.audience} sizes={props.sizes} />
		</>
	)
}

function Preview(props: { update: Update; siteUrl: string | null }) {
	const html = updateHtml(props.update, {
		siteUrl: props.siteUrl,
		unsubscribeUrl: PREVIEW_UNSUBSCRIBE_URL,
	})
	return (
		<div>
			<p class="muted">
				Preview · subject: <strong>{props.update.subject}</strong>
				{!props.siteUrl && <> · {NO_SITE_URL_PREVIEW}</>}
			</p>
			{/* sandbox: no scripts, forms or navigation, whatever the email holds; same origin only so its images load */}
			<iframe class="preview" title="Email preview" sandbox="allow-same-origin" srcdoc={html} />
		</div>
	)
}

// A new update, or a draft sent back with a problem (draft keeps what was typed)
export function NewUpdatePage(props: { draft: Draft; sizes: Record<UpdateAudience, number> }) {
	return (
		<>
			<p>
				<a href="/updates">← Farm updates</a>
			</p>
			<h1>New update</h1>
			<form method="post" action="/updates" class="editor-form">
				<UpdateFields draft={props.draft} sizes={props.sizes} />
				<div class="actions">
					<button type="submit">Save and preview</button>
				</div>
			</form>
		</>
	)
}

function SendingProgress(props: { detail: UpdateDetail }) {
	const { update, counts, failed } = props.detail
	const sent = counts.sent ?? 0
	const pending = counts.pending ?? 0
	const skipped = counts.skipped ?? 0
	return (
		<>
			<p>
				<strong>{sent}</strong> sent
				{pending ? `, ${pending} to go` : ''}
				{skipped ? `, ${skipped} not sent (unsubscribed or stopped)` : ''}
				{update.started_at && ` · started ${formatNy(update.started_at)}`}
				{update.finished_at && ` · finished ${formatNy(update.finished_at)}`}
			</p>
			{failed.length > 0 && (
				<>
					<h2 class="bad">Couldn't send to {people(failed.length)}</h2>
					<table>
						<tbody>
							{failed.map(f => (
								<tr>
									<td>{f.email}</td>
									<td class="muted">{f.last_error}</td>
								</tr>
							))}
						</tbody>
					</table>
				</>
			)}
		</>
	)
}

function DraftActions(props: { update: Update; size: number; now: Date }) {
	const id = props.update.id
	const to = people(props.size)
	return (
		<>
			<h2>Send it</h2>
			<form method="post" action={`/updates/${id}/test`} class="actions">
				<button type="submit" class="quiet">
					Send a test to me
				</button>
				<span class="muted">Arrives within a minute, with [Test] on the subject.</span>
			</form>
			<form method="post" action={`/updates/${id}/send`} class="actions">
				<label>
					<input type="checkbox" name="confirm" value="yes" required /> Yes, send it to {to}
				</label>
				<button type="submit">Send now</button>
			</form>
			<form method="post" action={`/updates/${id}/schedule`} class="actions">
				<input
					type="datetime-local"
					name="send_at"
					required
					min={toNyInput(props.now)}
					aria-label="Send at"
				/>
				<span class="muted">New York time</span>
				<button type="submit" class="quiet">
					Schedule
				</button>
			</form>
			<form method="post" action={`/updates/${id}/delete`} class="actions">
				<button type="submit" class="quiet">
					Delete draft
				</button>
			</form>
		</>
	)
}

export function UpdatePage(props: {
	detail: UpdateDetail
	siteUrl: string | null
	now: Date
	draft?: Draft // a save that didn't pass: what was typed
}) {
	const { update, audienceSizes } = props.detail
	const id = update.id
	const editing = update.status === 'draft'
	return (
		<>
			<p>
				<a href="/updates">← Farm updates</a>
			</p>
			<h1>
				{update.subject} <StatusTag update={update} />
			</h1>
			<p class="muted">To: {AUDIENCE_LABELS[update.audience]}</p>
			<div class="editor">
				<div>
					{editing ? (
						<>
							<form method="post" action={`/updates/${id}`}>
								<UpdateFields draft={props.draft ?? update} sizes={audienceSizes} />
								<div class="actions">
									<button type="submit">Save and preview</button>
								</div>
							</form>
							<DraftActions update={update} size={audienceSizes[update.audience]} now={props.now} />
						</>
					) : (
						<>
							{update.status === 'scheduled' && (
								<>
									<p>
										Goes to {people(audienceSizes[update.audience])} (as the list stands now) at{' '}
										<strong>{formatNy(update.send_at!)}</strong>.
									</p>
									<div class="actions">
										<form method="post" action={`/updates/${id}/test`}>
											<button type="submit" class="quiet">
												Send a test to me
											</button>
										</form>
										<form method="post" action={`/updates/${id}/unschedule`}>
											<button type="submit" class="quiet">
												Unschedule and edit
											</button>
										</form>
									</div>
								</>
							)}
							{update.status !== 'scheduled' && <SendingProgress detail={props.detail} />}
							{update.status === 'sending' && (
								<form method="post" action={`/updates/${id}/stop`} class="actions">
									<button type="submit" class="quiet">
										Stop sending
									</button>
									<span class="muted">The rest won't get it. Those sent can't be unsent.</span>
								</form>
							)}
						</>
					)}
				</div>
				<Preview update={update} siteUrl={props.siteUrl} />
			</div>
		</>
	)
}

function ContactRow(props: { contact: Contact }) {
	const c = props.contact
	return (
		<tr>
			<td>{c.email}</td>
			<td>
				{c.subscribed && <span class="tag">subscriber</span>}
				{c.orders > 0 && <span class="tag">customer</span>}
				{c.unsubscribed && <span class="tag bad">unsubscribed</span>}
			</td>
			<td>
				{c.subscribedAt && formatNyDate(c.subscribedAt)}
				{c.source && <span class="muted"> from {c.source}</span>}
			</td>
			<td>
				{c.orders > 0 && `${c.orders}`}
				{c.lastOrderAt && <span class="muted"> · last {formatNyDate(c.lastOrderAt)}</span>}
			</td>
		</tr>
	)
}

export function AudiencePage(props: {
	filter: ContactFilter
	contacts: Contact[]
	counts: Record<ContactFilter, number>
}) {
	return (
		<>
			<p>
				<a href="/updates">← Farm updates</a>
			</p>
			<h1>Who we can email</h1>
			<p class="muted">
				Subscribers signed up for farm updates (on the site, or by ticking the box when ordering).
				Past customers paid a deposit on an order. Anyone who unsubscribed is left out of every
				update.
			</p>
			<nav class="filters" aria-label="Filter">
				{CONTACT_FILTERS.map(f => (
					<a href={`/audience?filter=${f}`} aria-current={f === props.filter ? 'page' : undefined}>
						{CONTACT_FILTER_LABELS[f]} ({props.counts[f]})
					</a>
				))}
			</nav>
			<p>
				<a href={`/audience.csv?filter=${props.filter}`}>Download these as a spreadsheet (CSV)</a>
			</p>
			{props.contacts.length ? (
				<table>
					<thead>
						<tr>
							<th>Email</th>
							<th>Type</th>
							<th>Subscribed</th>
							<th>Orders</th>
						</tr>
					</thead>
					<tbody>
						{props.contacts.map(c => (
							<ContactRow contact={c} />
						))}
					</tbody>
				</table>
			) : (
				<p class="muted">Nobody here yet.</p>
			)}
		</>
	)
}
