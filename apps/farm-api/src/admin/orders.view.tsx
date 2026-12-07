/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// The admin's orders list for a run: confirmed orders by stop, with how to reach each customer,
// what they ordered and whether their emails went out; then payments that didn't go through.
import type { Selectable } from 'kysely'
import type { DeliveryRunTable, OrderMessageKind } from '../database.js'
import type { AdminOrder, MessageState, RunOrders } from '../orders/order.dto.js'

const MESSAGE_LABELS: Record<OrderMessageKind, string> = {
	confirmation: 'Confirmation email',
	owner_alert: 'Your alert',
	reminder: 'Reminder email',
}
const STATE_LABELS: Record<MessageState, string> = {
	sent: 'sent',
	pending: 'sending…',
	failed: 'FAILED',
	skipped: 'skipped',
	none: 'not yet',
}

function Messages(props: { order: AdminOrder }) {
	return (
		<ul class="plain">
			{props.order.messages.map(m => (
				<li class={m.state === 'failed' ? 'bad' : undefined} title={m.detail ?? undefined}>
					{MESSAGE_LABELS[m.kind]}: {STATE_LABELS[m.state]}
					{m.detail && (m.state === 'failed' || m.state === 'skipped') && (
						<span class="muted"> ({m.detail})</span>
					)}
				</li>
			))}
		</ul>
	)
}

function Customer(props: { order: AdminOrder }) {
	const o = props.order
	return (
		<>
			<strong>{o.name}</strong>
			<br />
			<a href={`tel:${o.phone.replace(/\D/g, '')}`}>{o.phone}</a>
			<br />
			<a href={`mailto:${o.email}`}>{o.email}</a>
		</>
	)
}

function StopOrders(props: { stopName: string; orders: AdminOrder[] }) {
	return (
		<>
			<h2>
				{props.stopName} <span class="muted">({props.orders.length})</span>
			</h2>
			<table>
				<thead>
					<tr>
						<th>Order</th>
						<th>Customer</th>
						<th>Items</th>
						<th>Est. total · deposit · balance</th>
						<th class="no-print">Messages</th>
					</tr>
				</thead>
				<tbody>
					{props.orders.map(o => (
						<tr>
							<td>
								<strong>#{o.orderNumber}</strong>
								<br />
								<span class="muted">{o.placedText}</span>
							</td>
							<td>
								<Customer order={o} />
							</td>
							<td>
								<ul class="plain">
									{o.lines.map(l => (
										<li>
											{l.text} <span class="muted">{l.totalText}</span>
										</li>
									))}
								</ul>
							</td>
							<td>
								{o.estTotalText}
								<br />
								<span class="muted">
									paid {o.depositText} · due {o.balanceText}
								</span>
							</td>
							<td class="no-print">
								<Messages order={o} />
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</>
	)
}

// Consecutive orders at the same stop (they arrive sorted by stop)
function byStop(orders: AdminOrder[]) {
	const groups: { stopName: string; orders: AdminOrder[] }[] = []
	for (const o of orders) {
		const last = groups.at(-1)
		if (last?.stopName === o.stopName) last.orders.push(o)
		else groups.push({ stopName: o.stopName, orders: [o] })
	}
	return groups
}

export function OrdersPage(props: { run: Selectable<DeliveryRunTable>; orders: RunOrders }) {
	const { run, orders } = props
	const t = orders.totals
	return (
		<>
			<p class="muted">
				<a href="/runs">Runs</a> / <a href={`/runs/${run.id}`}>{run.name}</a> /
			</p>
			<h1>Orders</h1>
			<p>
				<strong>
					{t.orders} order{t.orders === 1 ? '' : 's'}
				</strong>
				, {t.items} item{t.items === 1 ? '' : 's'} · deposits {t.depositsText} · estimated{' '}
				{t.estTotalText} <span class="muted">(~ marks estimates for items priced by weight)</span>
			</p>

			{orders.confirmed.length ? (
				byStop(orders.confirmed).map(g => <StopOrders stopName={g.stopName} orders={g.orders} />)
			) : (
				<p class="muted">No orders yet.</p>
			)}

			{orders.unpaid.length > 0 && (
				<section class="no-print">
					<h2>Payments that didn't go through</h2>
					<p class="muted">
						Not orders: the card was declined, or Square didn't answer (pending). Useful if someone
						asks about a payment that didn't work.
					</p>
					<table>
						<thead>
							<tr>
								<th>Attempt</th>
								<th>Customer</th>
								<th>Stop</th>
								<th>Est. total</th>
							</tr>
						</thead>
						<tbody>
							{orders.unpaid.map(o => (
								<tr>
									<td>
										#{o.orderNumber} <span class="status">{o.status}</span>
										<br />
										<span class="muted">{o.placedText}</span>
									</td>
									<td>
										<Customer order={o} />
									</td>
									<td>{o.stopName}</td>
									<td>{o.estTotalText}</td>
								</tr>
							))}
						</tbody>
					</table>
				</section>
			)}
		</>
	)
}
