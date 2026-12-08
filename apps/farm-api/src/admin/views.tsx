/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// Admin pages: plain server-rendered HTML forms, no client JavaScript. Reachable only over Tailscale.
import type { Child } from 'hono/jsx'
import type { Selectable } from 'kysely'
import type { DeliveryRunTable, RunMenuItemTable, StopTable } from '../database.js'
import type { Excluded, MenuRow } from '../menu/snapshot.js'
import { MAX_INSTRUCTIONS } from '../runs/run.dto.js'
import type { RunDetail } from '../runs/run.service.js'
import { formatNy, formatWindow, toNyInput } from '../time.js'
import { updateStyles } from './updates.view.js'

type Run = Selectable<DeliveryRunTable>
type Stop = Selectable<StopTable>
type MenuItem = Selectable<RunMenuItemTable>

export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`
const dollarsInput = (cents: number | undefined) =>
	cents === undefined ? '' : (cents / 100).toFixed(2)

const style = `
:root { color-scheme: light dark; --muted: #777; --line: #ccc5; --accent: #9a4a1c; }
body { font: 15px/1.5 system-ui, sans-serif; margin: 0 auto; max-width: 1000px; padding: 1rem; }
header { display: flex; justify-content: space-between; align-items: baseline; border-bottom: 1px solid var(--line); margin-bottom: 1rem; }
header a { color: inherit; text-decoration: none; font-weight: 600; }
header .nav { display: flex; gap: 1.25rem; align-items: baseline; } header .nav a:not(:first-child) { font-weight: 400; }
h1 { font-size: 1.5rem; margin: .5rem 0; } h2 { font-size: 1.15rem; margin-top: 2rem; }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; padding: .35rem .5rem; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-weight: 600; font-size: .85rem; color: var(--muted); }
form.inline { display: inline; } fieldset { border: 1px solid var(--line); padding: .75rem 1rem; }
label { display: block; margin: .4rem 0; } label span { display: inline-block; min-width: 9rem; }
input, textarea, button { font: inherit; } input[type=text], textarea { width: min(28rem, 100%); }
button, .button { padding: .3rem .8rem; border: 1px solid var(--accent); background: var(--accent); color: white; border-radius: 4px; cursor: pointer; text-decoration: none; }
button.quiet { background: transparent; color: inherit; border-color: var(--line); padding: .1rem .5rem; }
.muted { color: var(--muted); } .notice, .error { padding: .5rem .75rem; border-radius: 4px; margin: 1rem 0; }
.notice { background: #2a7a3b22; } .error { background: #b0303022; }
.status { font-size: .8rem; text-transform: uppercase; letter-spacing: .05em; padding: .1rem .4rem; border: 1px solid var(--line); border-radius: 4px; }
ul.plain { list-style: none; margin: 0; padding: 0; } .lines { white-space: pre-line; } label span, label textarea { vertical-align: top; } .bad { color: #b03030; font-weight: 600; }
@media print { header, form, .no-print { display: none; } }
`

export function Layout(props: {
	title: string
	user?: string
	notice?: string
	error?: string
	children: Child
}) {
	return (
		<html lang="en">
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<title>{props.title} · Farm admin</title>
				<style>{style + updateStyles}</style>
			</head>
			<body>
				<header>
					<nav class="nav">
						<a href="/runs">Farm admin</a>
						<a href="/runs">Runs</a>
						<a href="/updates">Farm updates</a>
						<a href="/audience">Audience</a>
					</nav>
					{props.user && <span class="muted">{props.user}</span>}
				</header>
				{props.notice && <p class="notice">{props.notice}</p>}
				{props.error && <p class="error">{props.error}</p>}
				{props.children}
			</body>
		</html>
	)
}

const DEPOSIT_HINT = 'charged when ordering; also the order minimum'
const DEPOSIT_LOCKED = "can't change: customers have paid it"

// depositLocked: once a run has orders, its deposit stays (customers paid it)
function RunFields(props: { run?: Run; defaultDepositCents?: number; depositLocked?: boolean }) {
	const depositNote = props.depositLocked ? DEPOSIT_LOCKED : DEPOSIT_HINT
	return (
		<>
			<label>
				<span>Name</span>
				<input
					type="text"
					name="name"
					required
					maxlength={255}
					value={props.run?.name ?? ''}
					placeholder="January run"
				/>
			</label>
			<label>
				<span>Order deadline</span>
				<input
					type="datetime-local"
					name="order_deadline"
					required
					value={props.run ? toNyInput(props.run.order_deadline) : ''}
				/>{' '}
				<span class="muted">New York time</span>
			</label>
			<label>
				<span>Deposit ($)</span>
				<input
					type="number"
					name="deposit"
					required
					min="0.01"
					step="0.01"
					value={dollarsInput(props.run?.deposit_cents ?? props.defaultDepositCents)}
					readonly={props.depositLocked}
				/>{' '}
				<span class="muted">{depositNote}</span>
			</label>
		</>
	)
}

export function RunsPage(props: {
	runs: (Pick<Run, 'id' | 'name' | 'status' | 'order_deadline' | 'deposit_cents'> & {
		stop_count: number | null
		item_count: number | null
		order_count: number | null
	})[]
	defaultDepositCents?: number
}) {
	return (
		<>
			<h1>Delivery runs</h1>
			{props.runs.length ? (
				<table>
					<thead>
						<tr>
							<th>Run</th>
							<th>Status</th>
							<th>Order deadline</th>
							<th>Deposit</th>
							<th>Stops</th>
							<th>Menu items</th>
							<th>Orders</th>
						</tr>
					</thead>
					<tbody>
						{props.runs.map(r => (
							<tr>
								<td>
									<a href={`/runs/${r.id}`}>{r.name}</a>
								</td>
								<td>
									<span class="status">{r.status}</span>
								</td>
								<td>{formatNy(r.order_deadline)}</td>
								<td>{dollars(r.deposit_cents)}</td>
								<td>{r.stop_count ?? 0}</td>
								<td>{r.item_count ?? 0}</td>
								<td>{r.order_count ?? 0}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p class="muted">No runs yet.</p>
			)}
			<h2>New run</h2>
			<form method="post" action="/runs">
				<RunFields defaultDepositCents={props.defaultDepositCents} />
				<button type="submit">Create draft run</button>
			</form>
		</>
	)
}

function StopFields(props: { stop?: Stop }) {
	return (
		<>
			<label>
				<span>Name</span>
				<input
					type="text"
					name="name"
					required
					maxlength={255}
					value={props.stop?.name ?? ''}
					placeholder="Bushwick"
				/>
			</label>
			<label>
				<span>Address</span>
				<input
					type="text"
					name="address"
					required
					maxlength={500}
					value={props.stop?.address ?? ''}
				/>
			</label>
			<label>
				<span>Instructions</span>
				<textarea
					name="instructions"
					rows={3}
					maxlength={MAX_INSTRUCTIONS}
					placeholder="Optional: where exactly to find us, e.g. by the north gate, look for the white van"
				>
					{props.stop?.instructions ?? ''}
				</textarea>{' '}
				<span class="muted">shown to customers with the address</span>
			</label>
			<label>
				<span>Pickup from</span>
				<input
					type="datetime-local"
					name="pickup_start"
					required
					value={props.stop ? toNyInput(props.stop.pickup_start) : ''}
				/>
			</label>
			<label>
				<span>Pickup until</span>
				<input
					type="datetime-local"
					name="pickup_end"
					required
					value={props.stop ? toNyInput(props.stop.pickup_end) : ''}
				/>{' '}
				<span class="muted">New York time</span>
			</label>
		</>
	)
}

export function priceText(
	m: Pick<MenuItem, 'pricing' | 'unit_price_cents' | 'avg_weight_lb' | 'est_price_cents'>,
) {
	return m.pricing === 'per_lb'
		? `~${dollars(m.est_price_cents)} (about ${m.avg_weight_lb} lb at ${dollars(m.unit_price_cents)}/lb)`
		: dollars(m.est_price_cents)
}

function MenuTable(props: {
	rows: Pick<
		MenuItem,
		| 'category'
		| 'item_name'
		| 'variation_name'
		| 'pricing'
		| 'unit_price_cents'
		| 'avg_weight_lb'
		| 'est_price_cents'
		| 'max_qty'
		| 'sold_out'
	>[]
}) {
	return (
		<table>
			<thead>
				<tr>
					<th>Category</th>
					<th>Item</th>
					<th>Variation</th>
					<th>Price</th>
					<th>Max per order</th>
					<th></th>
				</tr>
			</thead>
			<tbody>
				{props.rows.map(m => (
					<tr>
						<td>{m.category ?? <span class="muted">none</span>}</td>
						<td>{m.item_name}</td>
						<td>{m.variation_name}</td>
						<td>{priceText(m)}</td>
						<td>{m.max_qty ?? <span class="muted">no limit</span>}</td>
						<td>{m.sold_out && <span class="status">sold out</span>}</td>
					</tr>
				))}
			</tbody>
		</table>
	)
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const CLOSE_NOW =
	'Ordering closes by itself at the deadline. Close it now to stop taking orders early: the ' +
	"pick list is emailed, and it can't be reopened."
const LIVE_CHANGES =
	'Ordering is open: changes show on the order page straight away. Customers who have already ' +
	"ordered aren't told; their reminder the day before pickup has the current details."

type RunStop = RunDetail['stops'][number]

function StopActions(props: { run: RunDetail; stop: RunStop; index: number }) {
	const { run, stop, index } = props
	const base = `/runs/${run.id}`
	const { stops: canChangeStops, stopDetails } = run.editable
	const deletable = canChangeStops && stop.orderCount === 0
	return (
		<>
			{canChangeStops && (
				<>
					<form class="inline" method="post" action={`${base}/stops/${stop.id}/move`}>
						<input type="hidden" name="direction" value="up" />
						<button class="quiet" type="submit" disabled={index === 0} title="Move up">
							↑
						</button>
					</form>{' '}
					<form class="inline" method="post" action={`${base}/stops/${stop.id}/move`}>
						<input type="hidden" name="direction" value="down" />
						<button
							class="quiet"
							type="submit"
							disabled={index === run.stops.length - 1}
							title="Move down"
						>
							↓
						</button>
					</form>{' '}
				</>
			)}
			{stopDetails && <a href={`${base}/stops/${stop.id}/edit`}>Edit</a>}{' '}
			{deletable && (
				<form class="inline" method="post" action={`${base}/stops/${stop.id}/delete`}>
					<button class="quiet" type="submit">
						Delete
					</button>
				</form>
			)}
		</>
	)
}

export function RunPage(props: { run: RunDetail }) {
	const { run } = props
	const { stops, menu, orderCount, editable } = run
	const draft = run.status === 'draft'
	const open = run.status === 'open'
	const base = `/runs/${run.id}`
	const actions = editable.stops || editable.stopDetails
	return (
		<>
			<p class="muted">
				<a href="/runs">Runs</a> /
			</p>
			<h1>
				{run.name} <span class="status">{run.status}</span>
			</h1>
			<p>
				Order by <strong>{formatNy(run.order_deadline)}</strong> · deposit and minimum{' '}
				{dollars(run.deposit_cents)}
				{run.opened_at && ` · opened ${formatNy(run.opened_at)}`}
			</p>
			{!draft && (
				<p>
					<a class="button" href={`${base}/orders`}>
						Orders ({orderCount})
					</a>{' '}
					<a class="button" href={`${base}/pick-list`}>
						Pick list
					</a>
				</p>
			)}
			{open && <p class="muted">{LIVE_CHANGES}</p>}
			{open && (
				<details>
					<summary>Close ordering now</summary>
					<p class="muted">{CLOSE_NOW}</p>
					<form method="post" action={`${base}/close`}>
						<button type="submit">Close ordering</button>
					</form>
				</details>
			)}

			{editable.run && (
				<details>
					<summary>Edit run</summary>
					<form method="post" action={base}>
						<RunFields run={run} depositLocked={!editable.deposit} />
						<button type="submit">Save</button>
					</form>
				</details>
			)}

			<h2>Stops</h2>
			{stops.length ? (
				<table>
					<thead>
						<tr>
							<th>Stop</th>
							<th>Address</th>
							<th>Pickup</th>
							{!draft && <th>Orders</th>}
							{actions && <th></th>}
						</tr>
					</thead>
					<tbody>
						{stops.map((s, i) => (
							<tr>
								<td>{s.name}</td>
								<td>
									{s.address}
									{s.instructions && <div class="muted lines">{s.instructions}</div>}
								</td>
								<td>{formatWindow(s.pickup_start, s.pickup_end)}</td>
								{!draft && <td>{s.orderCount}</td>}
								{actions && (
									<td>
										<StopActions run={run} stop={s} index={i} />
									</td>
								)}
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p class="muted">No stops yet.</p>
			)}
			{editable.stops && (
				<details open={!stops.length}>
					<summary>Add a stop</summary>
					<form method="post" action={`${base}/stops`}>
						<StopFields />
						<button type="submit">Add stop</button>
					</form>
				</details>
			)}

			<h2>Menu</h2>
			{draft && (
				<p>
					<a class="button" href={`${base}/menu`}>
						Preview the menu and open ordering
					</a>
				</p>
			)}
			{open && (
				<p>
					{orderCount === 0 ? (
						<a class="button" href={`${base}/menu`}>
							Refresh the menu from Square
						</a>
					) : (
						<span class="muted">
							Frozen: this run has {plural(orderCount, 'order')}. Only sold-out status changes now.
						</span>
					)}
				</p>
			)}
			{menu.length ? <MenuTable rows={menu} /> : !draft && <p class="muted">No menu.</p>}
		</>
	)
}

export function StopEditPage(props: { run: RunDetail; stop: RunStop }) {
	const { run, stop } = props
	const base = `/runs/${run.id}`
	return (
		<>
			<p class="muted">
				<a href="/runs">Runs</a> / <a href={base}>{run.name}</a> /
			</p>
			<h1>Edit stop</h1>
			{stop.orderCount > 0 && (
				<p class="notice">
					{plural(stop.orderCount, 'order')} for this stop. Those customers aren't told about a
					change; their reminder the day before pickup has the current details. For a big change,
					email them from the Orders page.
				</p>
			)}
			<form method="post" action={`${base}/stops/${stop.id}`}>
				<StopFields stop={stop} />
				<button type="submit">Save</button> <a href={base}>Cancel</a>
			</form>
		</>
	)
}

const toTableRow = (r: MenuRow) => ({
	category: r.category,
	item_name: r.itemName,
	variation_name: r.variationName,
	pricing: r.pricing,
	unit_price_cents: r.unitPriceCents,
	avg_weight_lb: r.avgWeightLb,
	est_price_cents: r.estPriceCents,
	max_qty: r.maxQty,
	sold_out: r.soldOut,
})

export function MenuPreviewPage(props: {
	run: Run
	rows: MenuRow[]
	excluded: Excluded[]
	fingerprint: string
}) {
	const base = `/runs/${props.run.id}`
	const refresh = props.run.status === 'open'
	return (
		<>
			<p class="muted">
				<a href="/runs">Runs</a> / <a href={base}>{props.run.name}</a> /
			</p>
			<h1>{refresh ? 'Refresh the menu' : 'Open ordering'}</h1>
			<p>
				From Square just now: <strong>{props.rows.length}</strong> variation
				{props.rows.length === 1 ? '' : 's'} on the menu
				{props.excluded.length > 0 && (
					<>
						, <strong>{props.excluded.length}</strong> marked for online ordering but left out
						(below)
					</>
				)}
				.
			</p>
			{props.rows.length ? (
				<MenuTable rows={props.rows.map(toTableRow)} />
			) : (
				<p class="muted">Nothing is available to order online.</p>
			)}

			{props.excluded.length > 0 && (
				<>
					<h2>Left out</h2>
					<table>
						<thead>
							<tr>
								<th>Item</th>
								<th>Variation</th>
								<th>Why</th>
							</tr>
						</thead>
						<tbody>
							{props.excluded.map(e => (
								<tr>
									<td>{e.itemName}</td>
									<td>{e.variationName}</td>
									<td>{e.reason}</td>
								</tr>
							))}
						</tbody>
					</table>
				</>
			)}

			<form method="post" action={`${base}/open`} style="margin-top: 1.5rem">
				<input type="hidden" name="fingerprint" value={props.fingerprint} />
				<p>
					{refresh
						? 'This replaces the menu. Once the first order comes in, the menu is frozen.'
						: 'Opening makes this run live with this menu. It is frozen from the first order (only sold-out status changes).'}
				</p>
				<button type="submit" disabled={!props.rows.length}>
					{refresh ? 'Replace the menu' : 'Open ordering with this menu'}
				</button>{' '}
				<a href={base}>Cancel</a>
			</form>
		</>
	)
}

export function MessagePage(props: { heading: string; message: string; back?: string }) {
	return (
		<>
			<h1>{props.heading}</h1>
			<p>{props.message}</p>
			{props.back && <a href={props.back}>Back</a>}
		</>
	)
}
