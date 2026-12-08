// Database rows to the API's response shapes (order.dto.ts), and an order request to the rows to
// save. Display text (New York dates, per-lb estimates) is made here so the site doesn't need its own
// copy of those rules.
import type { Selectable } from 'kysely'
import type { DeliveryRunTable, MenuPricing, RunMenuItemTable, StopTable } from '../database.js'
import { formatNy, formatWindow } from '../time.js'
import type { OrderMessageKind } from '../database.js'
import type { OrderMessageRow } from '../notifications/notification.repository.js'
import type {
	AdminOrder,
	MenuItem,
	OrderInput,
	OrderMenu,
	PickList,
	PlacedOrder,
	RunOrders,
} from './order.dto.js'
import type { OrderWithLines, RunOrderLineRow, RunOrderRow } from './order.repository.js'

// The messages each order is owed, in the order they're sent
const MESSAGE_KINDS: OrderMessageKind[] = ['confirmation', 'reminder']
const DEFAULT_VARIATION = 'Regular'

type MenuRow = Selectable<RunMenuItemTable>

export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`

export function priceText(v: {
	pricing: MenuPricing
	unitPriceCents: number
	avgWeightLb: number | null
	estPriceCents: number
}) {
	return v.pricing === 'per_lb'
		? `~${dollars(v.estPriceCents)} (about ${v.avgWeightLb} lb at ${dollars(v.unitPriceCents)}/lb), final price by weight`
		: dollars(v.estPriceCents)
}

export function toOrderMenu(
	run: Selectable<DeliveryRunTable>,
	stops: Selectable<StopTable>[],
	rows: MenuRow[],
): OrderMenu {
	// Rows are sorted items-then-variations, so consecutive rows of an item group together.
	const items: MenuItem[] = []
	for (const r of rows) {
		let item = items.at(-1)
		if (item?.squareItemId !== r.square_item_id) {
			item = {
				squareItemId: r.square_item_id,
				name: r.item_name,
				category: r.category,
				description: r.description,
				imageUrls: r.image_urls,
				variations: [],
			}
			items.push(item)
		}
		const v = {
			pricing: r.pricing,
			unitPriceCents: r.unit_price_cents,
			avgWeightLb: r.avg_weight_lb,
			estPriceCents: r.est_price_cents,
		}
		item.variations.push({
			id: r.square_variation_id,
			name: r.variation_name,
			...v,
			priceText: priceText(v),
			maxQty: r.max_qty,
			soldOut: r.sold_out,
		})
	}

	return {
		run: {
			id: run.id,
			name: run.name,
			orderDeadline: run.order_deadline.toISOString(),
			deadlineText: formatNy(run.order_deadline),
			depositCents: run.deposit_cents,
			stops: stops.map(s => ({
				id: s.id,
				name: s.name,
				address: s.address,
				instructions: s.instructions,
				pickupStart: s.pickup_start.toISOString(),
				pickupEnd: s.pickup_end.toISOString(),
				windowText: formatWindow(s.pickup_start, s.pickup_end),
			})),
			items,
		},
	}
}

export function toPlacedOrder({ order, lines }: OrderWithLines): PlacedOrder {
	return {
		orderNumber: order.short_code,
		status: 'confirmed',
		run: { name: order.run_name, deadlineText: formatNy(order.order_deadline) },
		stop: {
			name: order.stop_name,
			address: order.address,
			instructions: order.instructions,
			windowText: formatWindow(order.pickup_start, order.pickup_end),
		},
		lines: lines.map(l => ({
			variationId: l.square_variation_id,
			itemName: l.item_name,
			variationName: l.variation_name,
			qty: l.qty,
			pricing: l.pricing,
			estPriceCents: l.est_price_cents,
			lineTotalCents: l.est_price_cents * l.qty,
		})),
		estTotalCents: order.est_total_cents,
		depositCents: order.deposit_cents,
		balanceCents: Math.max(order.est_total_cents - order.deposit_cents, 0),
	}
}

// --- The admin's orders list

const estimate = (cents: number, byWeight: boolean) => `${byWeight ? '~' : ''}${dollars(cents)}`

// "Lamb leg (Bone-in)"; Square's "Regular" (an item's only variation) isn't worth showing
const lineName = (l: { item_name: string; variation_name: string }) =>
	`${l.item_name}${l.variation_name === DEFAULT_VARIATION ? '' : ` (${l.variation_name})`}`

function toAdminOrder(
	order: RunOrderRow,
	lines: RunOrderLineRow[],
	messages: OrderMessageRow[],
): AdminOrder {
	const byWeight = lines.some(l => l.pricing === 'per_lb')
	return {
		id: order.id,
		orderNumber: order.short_code,
		status: order.status,
		placedText: formatNy(order.created_at),
		name: order.name,
		email: order.email,
		phone: order.phone,
		stopName: order.stop_name,
		lines: lines.map(l => ({
			text: `${l.qty} × ${lineName(l)}`,
			totalText: estimate(l.est_price_cents * l.qty, l.pricing === 'per_lb'),
		})),
		estTotalText: estimate(order.est_total_cents, byWeight),
		depositText: dollars(order.deposit_cents),
		balanceText: estimate(Math.max(order.est_total_cents - order.deposit_cents, 0), byWeight),
		squarePaymentId: order.square_payment_id,
		messages: MESSAGE_KINDS.map(kind => {
			const m = messages.find(x => x.kind === kind)
			return { kind, state: m?.status ?? 'none', detail: m?.last_error ?? null }
		}),
	}
}

export function toRunOrders(
	orders: RunOrderRow[],
	lines: RunOrderLineRow[],
	messages: OrderMessageRow[],
): RunOrders {
	const admin = orders.map(o =>
		toAdminOrder(
			o,
			lines.filter(l => l.order_id === o.id),
			messages.filter(m => m.order_id === o.id),
		),
	)
	const confirmed = orders.filter(o => o.status === 'confirmed')
	const confirmedIds = new Set(confirmed.map(o => o.id))
	return {
		confirmed: admin.filter(o => o.status === 'confirmed'),
		unpaid: admin.filter(o => o.status === 'failed' || o.status === 'pending'),
		totals: {
			orders: confirmed.length,
			items: lines.filter(l => confirmedIds.has(l.order_id)).reduce((sum, l) => sum + l.qty, 0),
			depositsText: dollars(confirmed.reduce((sum, o) => sum + o.deposit_cents, 0)),
			estTotalText: dollars(confirmed.reduce((sum, o) => sum + o.est_total_cents, 0)),
		},
	}
}

// What was ordered, as the menu said at order time
export function toOrderLineRows(lines: OrderInput['lines'], menu: Map<string, MenuRow>) {
	return lines.map(l => {
		const m = menu.get(l.variationId)!
		return {
			square_variation_id: l.variationId,
			qty: l.qty,
			item_name: m.item_name,
			variation_name: m.variation_name,
			pricing: m.pricing,
			unit_price_cents: m.unit_price_cents,
			avg_weight_lb: m.avg_weight_lb,
			est_price_cents: m.est_price_cents,
		}
	})
}

// --- The pick list

type RunRow = Selectable<DeliveryRunTable>
type StopRow = Selectable<StopTable>

export function toPickList(
	run: RunRow,
	stops: StopRow[],
	orders: RunOrderRow[],
	lines: RunOrderLineRow[],
): PickList {
	const confirmed = orders.filter(o => o.status === 'confirmed')
	const ids = new Set(confirmed.map(o => o.id))
	const picked = lines.filter(l => ids.has(l.order_id)) // already in menu order
	const runOrders = toRunOrders(confirmed, picked, [])

	const items: PickList['items'] = []
	for (const l of picked) {
		const name = lineName(l)
		const item = items.find(i => i.name === name)
		if (item) item.qty += l.qty
		else items.push({ name, qty: l.qty, byWeight: l.pricing === 'per_lb' })
	}

	const byWeight = picked.some(l => l.pricing === 'per_lb')
	const balanceCents = confirmed.reduce(
		(sum, o) => sum + Math.max(o.est_total_cents - o.deposit_cents, 0),
		0,
	)
	return {
		runId: run.id,
		runName: run.name,
		deadlineText: formatNy(run.order_deadline),
		items,
		stops: stops.map(s => ({
			name: s.name,
			address: s.address,
			instructions: s.instructions,
			windowText: formatWindow(s.pickup_start, s.pickup_end),
			orders: runOrders.confirmed.filter(o => confirmed.find(c => c.id === o.id)?.stop_id === s.id),
		})),
		totals: {
			...runOrders.totals,
			estTotalText: estimate(
				confirmed.reduce((sum, o) => sum + o.est_total_cents, 0),
				byWeight,
			),
			balanceText: estimate(balanceCents, byWeight),
		},
	}
}
