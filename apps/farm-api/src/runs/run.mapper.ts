// Requests to rows: what a run's forms and a menu snapshot store.
import type { Insertable } from 'kysely'
import type { RunMenuItemTable } from '../database.js'
import type { MenuRow } from '../menu/snapshot.js'
import type { RunInput, StopInput } from './run.dto.js'

export const toRunValues = (input: RunInput) => ({
	name: input.name.trim(),
	order_deadline: input.orderDeadline,
	deposit_cents: input.depositCents,
})

export const toStopValues = (input: StopInput) => ({
	name: input.name.trim(),
	address: input.address.trim(),
	instructions: input.instructions?.trim() || null,
	pickup_start: input.pickupStart,
	pickup_end: input.pickupEnd,
})

export const toMenuItemRows = (runId: number, rows: MenuRow[]): Insertable<RunMenuItemTable>[] =>
	rows.map(r => ({
		run_id: runId,
		square_item_id: r.squareItemId,
		square_variation_id: r.squareVariationId,
		item_name: r.itemName,
		variation_name: r.variationName,
		category: r.category,
		description: r.description,
		image_urls: JSON.stringify(r.imageUrls),
		pricing: r.pricing,
		unit_price_cents: r.unitPriceCents,
		avg_weight_lb: r.avgWeightLb,
		est_price_cents: r.estPriceCents,
		max_qty: r.maxQty,
		sold_out: r.soldOut,
		sort: r.sort,
	}))
