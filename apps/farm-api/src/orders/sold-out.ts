// The live sold-out check at order time: which of these variations Square says are sold out (or
// gone) at the Online orders location right now. The menu snapshot's sold_out can be minutes old.
import { z } from 'zod'
import type { SquareClient } from '../square/client.js'

const variation = z.object({
	id: z.string(),
	type: z.string(),
	is_deleted: z.boolean().optional(),
	item_variation_data: z
		.object({
			location_overrides: z
				.array(
					z.object({
						location_id: z.string().optional(),
						sold_out: z.boolean().optional(),
						sold_out_valid_until: z.string().optional(),
					}),
				)
				.optional(),
		})
		.optional(),
})

export type SoldOutCheck = (variationIds: string[]) => Promise<Set<string>>

export function squareSoldOutCheck(
	square: Pick<SquareClient, 'batchRetrieve'>,
	locationId: string,
	now = () => new Date(),
): SoldOutCheck {
	return async variationIds => {
		const found = new Map(
			(await square.batchRetrieve(variationIds)).map(o => variation.parse(o)).map(v => [v.id, v]),
		)
		const soldOut = new Set<string>()
		for (const id of variationIds) {
			const v = found.get(id)
			// Deleted since the run opened: can't be sold
			if (!v || v.is_deleted || v.type !== 'ITEM_VARIATION') {
				soldOut.add(id)
				continue
			}
			const override = v.item_variation_data?.location_overrides?.find(
				lo => lo.location_id === locationId,
			)
			const until = override?.sold_out_valid_until
			if (override?.sold_out && !(until && new Date(until) <= now())) soldOut.add(id)
		}
		return soldOut
	}
}
