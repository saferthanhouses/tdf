// What /order shows: the earliest open run whose deadline hasn't passed, with its stops and menu.
// Display strings (dates in New York time, price text) are made here so the site doesn't need its own
// copy of those rules.
import type { Kysely } from 'kysely'
import type { Database, MenuPricing } from '../database.js'
import { formatNy, formatWindow } from '../time.js'

export interface OrderMenu {
	run: {
		id: number
		name: string
		orderDeadline: string // ISO
		deadlineText: string // "Thu, Jan 8, 8:00 PM"
		depositCents: number // also the order minimum
		stops: { id: number; name: string; address: string; pickupStart: string; pickupEnd: string; windowText: string }[]
		items: {
			squareItemId: string
			name: string
			description: string | null
			imageUrls: string[]
			variations: {
				id: string
				name: string
				pricing: MenuPricing
				unitPriceCents: number
				avgWeightLb: number | null
				estPriceCents: number
				priceText: string // "$12.00", or "~$65.25 (about 4.5 lb at $14.50/lb), final price by weight"
				maxQty: number | null
				soldOut: boolean
			}[]
		}[]
	} | null
}

export const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`

export function priceText(v: { pricing: MenuPricing; unitPriceCents: number; avgWeightLb: number | null; estPriceCents: number }) {
	return v.pricing === 'per_lb'
		? `~${dollars(v.estPriceCents)} (about ${v.avgWeightLb} lb at ${dollars(v.unitPriceCents)}/lb), final price by weight`
		: dollars(v.estPriceCents)
}

export async function currentMenu(db: Kysely<Database>, now: Date): Promise<OrderMenu> {
	const run = await db
		.selectFrom('delivery_runs')
		.selectAll()
		.where('status', '=', 'open')
		.where('order_deadline', '>', now)
		.orderBy('order_deadline')
		.orderBy('id')
		.limit(1)
		.executeTakeFirst()
	if (!run) return { run: null }

	const [stops, rows] = await Promise.all([
		db.selectFrom('stops').selectAll().where('run_id', '=', run.id).orderBy('sort').orderBy('id').execute(),
		db.selectFrom('run_menu_items').selectAll().where('run_id', '=', run.id).orderBy('sort').execute(),
	])

	// Rows are sorted items-then-variations, so consecutive rows of an item group together.
	const items: NonNullable<OrderMenu['run']>['items'] = []
	for (const r of rows) {
		let item = items.at(-1)
		if (item?.squareItemId !== r.square_item_id) {
			item = { squareItemId: r.square_item_id, name: r.item_name, description: r.description, imageUrls: r.image_urls, variations: [] }
			items.push(item)
		}
		const v = { pricing: r.pricing, unitPriceCents: r.unit_price_cents, avgWeightLb: r.avg_weight_lb, estPriceCents: r.est_price_cents }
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
