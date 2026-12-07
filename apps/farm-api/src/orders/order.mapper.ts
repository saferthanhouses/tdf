// Database rows to the API's response shapes (order.dto.ts), and an order request to the rows to
// save. Display text (New York dates, per-lb estimates) is made here so the site doesn't need its own
// copy of those rules.
import type { Selectable } from 'kysely'
import type { DeliveryRunTable, MenuPricing, RunMenuItemTable, StopTable } from '../database.js'
import { formatNy, formatWindow } from '../time.js'
import type { MenuItem, OrderInput, OrderMenu, PlacedOrder } from './order.dto.js'
import type { OrderWithLines } from './order.repository.js'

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
