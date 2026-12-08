// Orders to the emails about them: the customer's confirmation and reminder, and the owner's daily
// summary. Rendered the same way every time from the same data (nothing depends on the current
// time), so a retried send is the same email and the provider can drop the repeat.
import type { MenuPricing } from '../database.js'
import { dollars } from '../orders/order.mapper.js'
import { formatNy, formatNyDate, formatWindow } from '../time.js'
import { calendarFile } from './calendar.js'
import type { EmailMessage } from './notification.dto.js'
import type { PickList } from '../orders/order.dto.js'
import type {
	findLinesOf,
	NewSubscriberRow,
	OrderForMessage,
	PlacedOrderRow,
	RunForMessage,
	RunTotalsRows,
} from './notification.repository.js'

const FARM_NAME = 'Thistledown Farm'
// Square names an item's only variation "Regular": not worth showing.
const DEFAULT_VARIATION = 'Regular'
const DEPOSIT_TEXT =
	'Your deposit is applied toward your total at pickup. ' +
	'The balance is paid by card or cash when you collect your order.'
const NON_REFUNDABLE_TEXT = 'Deposits are non-refundable.'
const BY_WEIGHT_TEXT = '~ Priced by weight: the final price is set when it’s weighed at pickup.'

export const escapeHtml = (value: string) =>
	value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')

// Prices by weight are estimates: "~$65.25"
const price = (cents: number, pricing: MenuPricing) =>
	`${pricing === 'per_lb' ? '~' : ''}${dollars(cents)}`

function lineName(l: { item_name: string; variation_name: string }) {
	const variation = l.variation_name === DEFAULT_VARIATION ? '' : ` (${l.variation_name})`
	return `${l.item_name}${variation}`
}

function summary(order: OrderForMessage) {
	const byWeight = order.lines.some(l => l.pricing === 'per_lb')
	const estimate = byWeight ? '~' : ''
	return {
		byWeight,
		lines: order.lines.map(l => ({
			text: `${l.qty} × ${lineName(l)}`,
			total: price(l.est_price_cents * l.qty, l.pricing),
		})),
		totals: [
			{ label: 'Estimated total', value: `${estimate}${dollars(order.est_total_cents)}` },
			{ label: 'Deposit paid', value: dollars(order.deposit_cents) },
			{
				label: 'Estimated balance at pickup',
				value: `${estimate}${dollars(Math.max(order.est_total_cents - order.deposit_cents, 0))}`,
			},
		],
	}
}

const pickupText = (order: OrderForMessage) => formatWindow(order.pickup_start, order.pickup_end)

// --- HTML pieces (a single column with inline styles: what email clients render reliably)

export const paragraph = (html: string, style = '') =>
	`<p style="margin:0 0 14px;${style}">${html}</p>`

export function htmlEmail(heading: string, sections: string[]) {
	return [
		// UTF-8 declared in the document too: some clients ignore the email's own header (× – ’)
		'<!doctype html><html lang="en"><head><meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<title>${escapeHtml(heading)}</title></head>`,
		'<body style="margin:0;padding:24px 12px;background:#f6f3ee;">',
		'<div style="max-width:560px;margin:0 auto;background:#ffffff;padding:28px 24px;',
		'border-radius:8px;',
		'font:15px/1.5 Georgia,serif;color:#2b2622;">',
		`<h1 style="font-size:22px;margin:0 0 18px;">${escapeHtml(heading)}</h1>`,
		...sections,
		`<p style="margin:24px 0 0;color:#6b625a;">${FARM_NAME}</p>`,
		'</div></body></html>',
	].join('')
}

// Escaped, with the instructions' line breaks kept
export const htmlLines = (text: string) => escapeHtml(text).replace(/\n/g, '<br>')

function pickupHtml(order: OrderForMessage) {
	const lines = [order.stop_name, order.address, pickupText(order), order.instructions]
	const body = lines
		.filter(l => l)
		.map(l => htmlLines(l!))
		.join('<br>')
	return paragraph(`<strong>Pickup</strong><br>${body}`)
}

function orderTableHtml(order: OrderForMessage) {
	const s = summary(order)
	const cell = 'padding:4px 0;border-bottom:1px solid #e8e2da;'
	const row = (left: string, right: string, extra = '') =>
		`<tr><td style="${cell}${extra}">${escapeHtml(left)}</td>` +
		`<td style="${cell}${extra}text-align:right;white-space:nowrap;">${escapeHtml(right)}</td></tr>`
	return [
		'<table role="presentation" style="width:100%;border-collapse:collapse;margin:0 0 14px;">',
		...s.lines.map(l => row(l.text, l.total)),
		...s.totals.map((t, i) => row(t.label, t.value, i === 0 ? 'font-weight:bold;' : '')),
		'</table>',
		s.byWeight ? paragraph(escapeHtml(BY_WEIGHT_TEXT), 'font-size:13px;color:#6b625a;') : '',
	].join('')
}

// --- Plain-text pieces

const textBlock = (lines: (string | false)[]) => lines.filter(l => l !== false).join('\n')

function pickupLines(order: OrderForMessage) {
	const instructions = order.instructions ? [order.instructions] : []
	return ['Pickup', order.stop_name, order.address, pickupText(order), ...instructions]
}

function orderLines(order: OrderForMessage) {
	const s = summary(order)
	return [
		...s.lines.map(l => `${l.text}: ${l.total}`),
		'',
		...s.totals.map(t => `${t.label}: ${t.value}`),
		s.byWeight && '',
		s.byWeight && BY_WEIGHT_TEXT,
	]
}

// --- The messages

export function toConfirmationEmail(order: OrderForMessage): EmailMessage {
	const deadline = formatNy(order.order_deadline)
	const changeText = `To change or cancel your order, reply to this email before ${deadline}.`
	const heading = `Thanks, ${order.name}! Your order is in.`
	const intro = `Order #${order.short_code} · ${order.run_name}`
	const ics = calendarFile({
		uid: `${order.id}@orders.thistledown`,
		stamp: order.created_at,
		start: order.pickup_start,
		end: order.pickup_end,
		summary: `Pick up ${FARM_NAME} order #${order.short_code}`,
		location: `${order.stop_name}, ${order.address}`,
		description: [`Order #${order.short_code}.`, order.instructions, DEPOSIT_TEXT]
			.filter(Boolean)
			.join('\n'),
	})

	return {
		to: order.email,
		subject: `Order #${order.short_code} confirmed: pickup ${formatNyDate(order.pickup_start)}`,
		html: htmlEmail(heading, [
			paragraph(`<strong>${escapeHtml(intro)}</strong>`),
			pickupHtml(order),
			orderTableHtml(order),
			paragraph(escapeHtml(DEPOSIT_TEXT)),
			paragraph(escapeHtml(NON_REFUNDABLE_TEXT)),
			paragraph(escapeHtml(changeText)),
		]),
		text: textBlock([
			heading,
			'',
			intro,
			'',
			...pickupLines(order),
			'',
			...orderLines(order),
			'',
			DEPOSIT_TEXT,
			NON_REFUNDABLE_TEXT,
			changeText,
			'',
			FARM_NAME,
		]),
		attachments: [{ filename: 'pickup.ics', content: Buffer.from(ics).toString('base64') }],
	}
}

export function toReminderEmail(order: OrderForMessage): EmailMessage {
	const heading = `See you at pickup, ${order.name}`
	const intro = `Order #${order.short_code} · ${order.run_name}`
	const balanceText = 'Bring card or cash for the balance.'
	return {
		to: order.email,
		subject: `Reminder: pick up order #${order.short_code} on ${formatNyDate(order.pickup_start)}`,
		html: htmlEmail(heading, [
			paragraph(`<strong>${escapeHtml(intro)}</strong>`),
			pickupHtml(order),
			orderTableHtml(order),
			paragraph(escapeHtml(balanceText)),
		]),
		text: textBlock([
			heading,
			'',
			intro,
			'',
			...pickupLines(order),
			'',
			...orderLines(order),
			'',
			balanceText,
			'',
			FARM_NAME,
		]),
	}
}

// --- The owner's daily summary

export interface DailySummaryData {
	to: string // the farm's orders address
	until: Date // the end of the 24 hours it covers (9pm New York)
	placed: PlacedOrderRow[] // orders placed in those 24 hours, any outcome
	lines: Awaited<ReturnType<typeof findLinesOf>> // the new orders' lines
	totals: RunTotalsRows // each run's confirmed orders up to `until`
	subscribers: NewSubscriberRow[] // farm updates signups in those 24 hours
	listSize: number // everyone on the farm updates list at `until`
}

// "jo@example.com (from /markets)"
const subscriberLine = (s: NewSubscriberRow) => `${s.email}${s.source ? ` (from ${s.source})` : ''}`

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const UNPAID_LABELS: Record<string, string> = {
	failed: 'card declined',
	pending: 'no answer from Square',
}

// What a run with activity that day contributes: its new orders, failed payments and totals
function runSection(data: DailySummaryData, runId: number) {
	const placed = data.placed.filter(o => o.run_id === runId)
	const run = placed[0]!
	// "2 × Pie, 1 × Lamb (Bone-in): ~$90.25", with ~ when a line is priced by weight
	const orderDetail = (o: PlacedOrderRow) => {
		const lines = data.lines.filter(l => l.order_id === o.id)
		const items = lines.map(l => `${l.qty} × ${lineName(l)}`).join(', ')
		const estimated = lines.some(l => l.pricing === 'per_lb') ? '~' : ''
		return `${items}: ${estimated}${dollars(o.est_total_cents)}`
	}

	const orders = data.totals.orders.filter(o => o.run_id === runId)
	const items = data.totals.items.filter(i => i.run_id === runId)
	const estimate = items.some(i => i.pricing === 'per_lb') ? '~' : ''
	const deposits = orders.reduce((sum, o) => sum + o.deposit_cents, 0)
	const estTotal = orders.reduce((sum, o) => sum + o.est_total_cents, 0)
	const stops: { name: string; count: number }[] = []
	for (const o of orders) {
		const stop = stops.find(s => s.name === o.stop_name)
		if (stop) stop.count++
		else stops.push({ name: o.stop_name, count: 1 })
	}

	return {
		heading: `${run.run_name} (orders close ${formatNy(run.order_deadline)})`,
		newOrders: placed
			.filter(o => o.status === 'confirmed')
			.map(o => ({
				label: `#${o.short_code} ${o.name}, ${o.stop_name}`,
				detail: orderDetail(o),
			})),
		unpaid: placed
			.filter(o => o.status !== 'confirmed')
			.map(o => `#${o.short_code} ${o.name} (${UNPAID_LABELS[o.status] ?? o.status})`),
		totalsText:
			`${plural(orders.length, 'order')} · deposits ${dollars(deposits)}` +
			` · estimated ${estimate}${dollars(estTotal)}`,
		stopsText: stops.map(s => `${s.name} ${s.count}`).join(' · '),
		items: items.map(i => `${i.qty} × ${lineName(i)}`),
	}
}

const listItem = (text: string) => `<li>${escapeHtml(text)}</li>`

export function toDailySummaryEmail(data: DailySummaryData): EmailMessage {
	const day = formatNyDate(data.until)
	const confirmed = data.placed.filter(o => o.status === 'confirmed').length
	const unpaid = data.placed.length - confirmed
	const runIds = [...new Set(data.placed.map(o => o.run_id))]
	const sections = runIds.map(id => runSection(data, id))
	// A day with only new subscribers is about them, not about (no) orders
	const hasOrders = data.placed.length > 0
	const newSubs = data.subscribers.length
	const heading = hasOrders ? `Orders for ${day}` : `New subscribers for ${day}`
	const unpaidText = unpaid ? `, and ${plural(unpaid, 'payment')} that didn't go through` : ''
	const ordersIntro = `${plural(confirmed, 'new order')} in the 24 hours to 9pm${unpaidText}.`
	const subsIntro = `${plural(newSubs, 'new farm updates subscriber')} in the 24 hours to 9pm.`
	const intro = hasOrders ? ordersIntro : subsIntro
	const footer = hasOrders
		? 'Contact details and each order in full: the Orders page in the farm admin.'
		: ''
	const subsHeading = `New farm updates subscribers (${newSubs})`
	const people = data.listSize === 1 ? 'person' : 'people'
	const listSizeText = `${data.listSize} ${people} on the list in all.`
	const subscriberLines = data.subscribers.map(subscriberLine)

	const list = (items: string[]) =>
		`<ul style="margin:0 0 14px;padding-left:20px;">${items.map(listItem).join('')}</ul>`
	const html = htmlEmail(heading, [
		paragraph(escapeHtml(intro)),
		...sections.map(s =>
			[
				`<h2 style="font-size:17px;margin:22px 0 10px;">${escapeHtml(s.heading)}</h2>`,
				s.newOrders.length
					? paragraph('<strong>New orders</strong>', 'margin-bottom:4px;') +
						list(s.newOrders.map(o => `${o.label}: ${o.detail}`))
					: '',
				s.unpaid.length
					? paragraph("<strong>Didn't go through</strong>", 'margin-bottom:4px;') + list(s.unpaid)
					: '',
				paragraph(`<strong>The run so far:</strong> ${escapeHtml(s.totalsText)}`),
				s.stopsText ? paragraph(`<strong>By stop:</strong> ${escapeHtml(s.stopsText)}`) : '',
				s.items.length
					? paragraph('<strong>To prepare</strong>', 'margin-bottom:4px;') + list(s.items)
					: '',
			].join(''),
		),
		newSubs
			? `<h2 style="font-size:17px;margin:22px 0 10px;">${escapeHtml(subsHeading)}</h2>` +
				list(subscriberLines) +
				paragraph(escapeHtml(listSizeText))
			: '',
		footer ? paragraph(escapeHtml(footer), 'font-size:13px;color:#6b625a;') : '',
	])
	const text = textBlock([
		heading,
		'',
		intro,
		...sections.flatMap(s => [
			'',
			s.heading,
			...(s.newOrders.length
				? ['New orders:', ...s.newOrders.map(o => `- ${o.label}: ${o.detail}`)]
				: []),
			...(s.unpaid.length ? ["Didn't go through:", ...s.unpaid.map(u => `- ${u}`)] : []),
			`The run so far: ${s.totalsText}`,
			...(s.stopsText ? [`By stop: ${s.stopsText}`] : []),
			...(s.items.length ? ['To prepare:', ...s.items.map(i => `- ${i}`)] : []),
		]),
		...(newSubs
			? ['', `${subsHeading}:`, ...subscriberLines.map(l => `- ${l}`), listSizeText]
			: []),
		...(footer ? ['', footer] : []),
	])

	const unpaidExtra = unpaid ? `, ${unpaid} didn't go through` : ''
	const subsExtra = newSubs ? `, ${plural(newSubs, 'new subscriber')}` : ''
	const subject = hasOrders
		? `Orders for ${day}: ${confirmed} new${unpaidExtra}${subsExtra}`
		: `New subscribers for ${day}: ${newSubs}`
	return {
		to: data.to,
		subject,
		html,
		text,
	}
}

// --- The owner's emails about a run

const muted = 'color:#6b625a;'
const cellStyle = 'padding:4px 8px 4px 0;border-bottom:1px solid #e8e2da;vertical-align:top;'
const tableStyle = 'width:100%;border-collapse:collapse;margin:0 0 14px;'
const listStyle = 'margin:0 0 14px;padding-left:20px;'
const subheading = (html: string) => `<h2 style="font-size:17px;margin:22px 0 6px;">${html}</h2>`
const PICK_LIST_FOOTER = 'A printable copy is on the Pick list page of the run in the farm admin.'
const NOTHING_TO_BRING = 'Nothing: no orders.'
const NO_ORDERS = 'No orders.'

const weightMark = (byWeight: boolean) => (byWeight ? ' (by weight)' : '')

type PickStop = PickList['stops'][number]
type PickOrder = PickStop['orders'][number]
type PickItem = PickList['items'][number]

const orderMoney = (o: PickOrder) =>
	`${o.estTotalText} · paid ${o.depositText} · due ${o.balanceText}`
const itemText = (i: PickItem) => `${i.qty} × ${i.name}${weightMark(i.byWeight)}`
const cell = (html: string, extra = '') => `<td style="${cellStyle}${extra}">${html}</td>`

function pickOrderRow(o: PickOrder) {
	const cells = [
		cell(`<strong>#${escapeHtml(o.orderNumber)}</strong>`, 'white-space:nowrap;'),
		cell(`${escapeHtml(o.name)}<br>${escapeHtml(o.phone)}`),
		cell(o.lines.map(l => escapeHtml(l.text)).join('<br>')),
		cell(escapeHtml(orderMoney(o)), 'white-space:nowrap;'),
	]
	return `<tr>${cells.join('')}</tr>`
}

function pickStopHtml(stop: PickStop) {
	const rows = stop.orders.map(pickOrderRow).join('')
	const where = [stop.windowText, stop.address, stop.instructions].filter((w): w is string =>
		Boolean(w),
	)
	const whereHtml = where.map(w => escapeHtml(w).replace(/\n/g, '<br>')).join('<br>')
	const orders = stop.orders.length
		? `<table role="presentation" style="${tableStyle}">${rows}</table>`
		: paragraph(NO_ORDERS, muted)
	const count = `<span style="font-weight:normal;${muted}">(${stop.orders.length})</span>`
	return subheading(`${escapeHtml(stop.name)} ${count}`) + paragraph(whereHtml, muted) + orders
}

function pickStopText(stop: PickStop) {
	const empty = stop.orders.length ? [] : [NO_ORDERS]
	return [
		'',
		`${stop.name} (${stop.orders.length})`,
		stop.windowText,
		stop.address,
		...(stop.instructions ? [stop.instructions] : []),
		...empty,
		...stop.orders.flatMap(o => [
			'',
			`#${o.orderNumber} ${o.name}, ${o.phone}`,
			...o.lines.map(l => `  ${l.text}`),
			`  ${orderMoney(o)}`,
		]),
	]
}

export function toPickListEmail(list: PickList, to: string): EmailMessage {
	const t = list.totals
	const heading = `Pick list: ${list.runName}`
	const counts = `${plural(t.orders, 'order')}, ${plural(t.items, 'item')}`
	const intro =
		`Ordering closed ${list.deadlineText}. ${counts}: estimated ${t.estTotalText}, ` +
		`deposits paid ${t.depositsText}, ${t.balanceText} to collect.`
	const itemsHtml = list.items.length
		? `<ul style="${listStyle}">${list.items.map(i => listItem(itemText(i))).join('')}</ul>`
		: paragraph(NOTHING_TO_BRING, muted)
	const itemsText = list.items.length ? list.items.map(i => `- ${itemText(i)}`) : [NOTHING_TO_BRING]

	const html = htmlEmail(heading, [
		paragraph(escapeHtml(intro)),
		subheading('To bring'),
		itemsHtml,
		...list.stops.map(pickStopHtml),
		paragraph(escapeHtml(PICK_LIST_FOOTER), `font-size:13px;${muted}`),
	])
	const text = textBlock([
		heading,
		'',
		intro,
		'',
		'To bring:',
		...itemsText,
		...list.stops.flatMap(pickStopText),
		'',
		PICK_LIST_FOOTER,
	])
	return { to, subject: `${heading} (${plural(t.orders, 'order')})`, html, text }
}

const NO_OPEN_RUN = 'Online ordering has no open run'

export function toNoOpenRunEmail(run: RunForMessage, to: string): EmailMessage {
	const lines = [
		`Ordering for ${run.name} closed, and no other run is open.`,
		'Until one is, the order page says the next ordering window opens soon.',
		'To take orders again, create the next run in the farm admin and open ordering.',
	]
	return {
		to,
		subject: NO_OPEN_RUN,
		html: htmlEmail(
			NO_OPEN_RUN,
			lines.map(l => paragraph(escapeHtml(l))),
		),
		text: textBlock([NO_OPEN_RUN, '', ...lines]),
	}
}
