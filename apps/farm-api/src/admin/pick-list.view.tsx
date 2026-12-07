/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// A run's pick list, to print for packing and pickup: what to bring, then each stop's confirmed
// orders with how much is left to collect. The same content as the email sent when ordering closes.
import type { PickList } from '../orders/order.dto.js'

const BY_WEIGHT = 'by weight: the total is an estimate until it is weighed'
const NOTHING = 'Nothing: no confirmed orders.'
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const PRINT = "Print it from the browser (⌘P): the admin's header and links are left off."

function Stop(props: { stop: PickList['stops'][number] }) {
	const { stop } = props
	return (
		<section class="stop">
			<h2>
				{stop.name} <span class="muted">({stop.orders.length})</span>
			</h2>
			<p class="muted lines">
				{stop.windowText}
				{'\n'}
				{stop.address}
				{stop.instructions && `\n${stop.instructions}`}
			</p>
			{stop.orders.length ? (
				<table>
					<thead>
						<tr>
							<th>✓</th>
							<th>Order</th>
							<th>Customer</th>
							<th>Items</th>
							<th>Estimate</th>
							<th>Paid</th>
							<th>To collect</th>
						</tr>
					</thead>
					<tbody>
						{stop.orders.map(o => (
							<tr>
								<td>☐</td>
								<td>
									<strong>#{o.orderNumber}</strong>
								</td>
								<td>
									{o.name}
									<br />
									{o.phone}
								</td>
								<td class="lines">{o.lines.map(l => l.text).join('\n')}</td>
								<td>{o.estTotalText}</td>
								<td>{o.depositText}</td>
								<td>
									<strong>{o.balanceText}</strong>
								</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p class="muted">No orders.</p>
			)}
		</section>
	)
}

export function PickListPage(props: { list: PickList; status: string }) {
	const { list, status } = props
	const t = list.totals
	const base = `/runs/${list.runId}`
	const closes = status === 'open' ? 'Ordering closes' : 'Ordering closed'
	return (
		<>
			<p class="muted no-print">
				<a href="/runs">Runs</a> / <a href={base}>{list.runName}</a> /
			</p>
			<h1>
				Pick list: {list.runName} <span class="status">{status}</span>
			</h1>
			<p>
				{closes} {list.deadlineText} · {count(t.orders, 'order')}, {count(t.items, 'item')} ·
				estimated {t.estTotalText} · deposits paid {t.depositsText} ·{' '}
				<strong>{t.balanceText}</strong> to collect
			</p>
			<p class="muted no-print">{PRINT}</p>

			<h2>To bring</h2>
			{list.items.length ? (
				<table>
					<tbody>
						{list.items.map(i => (
							<tr>
								<td>
									<strong>{i.qty}</strong>
								</td>
								<td>
									{i.name}
									{i.byWeight && <span class="muted"> ({BY_WEIGHT})</span>}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p class="muted">{NOTHING}</p>
			)}

			{list.stops.map(stop => (
				<Stop stop={stop} />
			))}
		</>
	)
}
