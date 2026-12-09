// Square catalog -> a run's menu snapshot (run_menu_items), plus the variations that were marked
// "Available to order online" but left out, with the reason, for the admin preview. Pure, so it's
// tested against fixture JSON in snapshot.test.ts.
import { z } from 'zod'

// Only the fields we use. Unknown fields are ignored; a field we use with the wrong shape fails the
// parse, so a changed API fails the snapshot instead of producing a wrong menu.
const money = z.object({ amount: z.number().int(), currency: z.string() })
const attributeValue = z.object({
	custom_attribute_definition_id: z.string().optional(),
	boolean_value: z.boolean().optional(),
	number_value: z.string().optional(), // a decimal as a string, e.g. "4.5"
})
const placement = {
	id: z.string(),
	is_deleted: z.boolean().optional(),
	present_at_all_locations: z.boolean().optional(),
	present_at_location_ids: z.array(z.string()).optional(),
	absent_at_location_ids: z.array(z.string()).optional(),
	custom_attribute_values: z.record(z.string(), attributeValue).optional(),
}
const variation = z.object({
	...placement,
	type: z.literal('ITEM_VARIATION'),
	item_variation_data: z.object({
		name: z.string().optional(),
		ordinal: z.number().optional(),
		pricing_type: z.string().optional(),
		price_money: money.optional(),
		measurement_unit_id: z.string().optional(),
		location_overrides: z
			.array(
				z.object({
					location_id: z.string().optional(),
					pricing_type: z.string().optional(),
					price_money: money.optional(),
					sold_out: z.boolean().optional(),
					sold_out_valid_until: z.string().optional(),
				}),
			)
			.optional(),
	}),
})
const item = z.object({
	...placement,
	type: z.literal('ITEM'),
	item_data: z.object({
		name: z.string().optional(),
		description_plaintext: z.string().optional(),
		description: z.string().optional(), // deprecated, kept as a fallback
		image_ids: z.array(z.string()).optional(),
		is_archived: z.boolean().optional(),
		// The item's main category; else the first of its categories; else the deprecated single one
		reporting_category: z.object({ id: z.string() }).loose().optional(),
		categories: z.array(z.object({ id: z.string() }).loose()).optional(),
		category_id: z.string().optional(),
		variations: z.array(variation).optional(),
	}),
})
const image = z.object({ id: z.string(), type: z.literal('IMAGE'), image_data: z.object({ url: z.string().optional() }) })
const measurementUnit = z.object({
	id: z.string(),
	type: z.literal('MEASUREMENT_UNIT'),
	measurement_unit_data: z.object({
		measurement_unit: z
			.object({
				weight_unit: z.string().optional(),
				// A unit made in the Dashboard ("lb", "Per pound"…): a name and no weight type
				custom_unit: z
					.object({ name: z.string().optional(), abbreviation: z.string().optional() })
					.loose()
					.optional(),
			})
			.loose(),
	}),
})
const category = z.object({
	id: z.string(),
	type: z.literal('CATEGORY'),
	is_deleted: z.boolean().optional(),
	category_data: z.object({ name: z.string().optional() }).loose(),
})
const anyObject = z.object({ type: z.string() }).loose()

// The catalog object types a snapshot needs.
export const SNAPSHOT_TYPES = ['ITEM', 'IMAGE', 'MEASUREMENT_UNIT', 'CATEGORY']

type SquareObject = z.infer<typeof variation> | z.infer<typeof item>

export interface SnapshotConfig {
	locationId: string // the "Online orders" location
	orderableAttributeId: string // definition IDs printed by scripts/square-setup-attributes.ts
	maxQtyAttributeId: string
	avgWeightAttributeId: string
}

export interface MenuRow {
	squareItemId: string
	squareVariationId: string
	itemName: string
	variationName: string
	category: string | null // the Square category it's listed under on /order; null: none
	description: string | null
	imageUrls: string[]
	pricing: 'fixed' | 'per_lb'
	unitPriceCents: number // the fixed price, or the price per lb
	avgWeightLb: number | null // per_lb only
	estPriceCents: number // the fixed price, or round(price per lb x average weight)
	maxQty: number | null // most one order may contain; null = no limit
	soldOut: boolean
	sort: number
}

export interface Excluded {
	itemName: string
	variationName: string
	reason: string
}

export interface Snapshot {
	rows: MenuRow[]
	excluded: Excluded[]
}

// Square's location rules: present everywhere except absent_at_location_ids, or (when
// present_at_all_locations is false) only at present_at_location_ids. The default is everywhere.
function presentAt(o: SquareObject, locationId: string) {
	return o.present_at_all_locations === false
		? (o.present_at_location_ids ?? []).includes(locationId)
		: !(o.absent_at_location_ids ?? []).includes(locationId)
}

// Look values up by definition ID, not by map key: the key gets an app-ID prefix when another
// application created the definition.
function attribute(o: SquareObject, definitionId: string) {
	return Object.values(o.custom_attribute_values ?? {}).find(v => v.custom_attribute_definition_id === definitionId)
}

function numberOf(o: SquareObject, definitionId: string): number | undefined {
	const raw = attribute(o, definitionId)?.number_value
	if (raw === undefined || raw.trim() === '') return undefined
	const n = Number(raw)
	return Number.isFinite(n) ? n : undefined
}

const UNIT_NAMES: Record<string, string> = {
	IMPERIAL_WEIGHT_OUNCE: 'ounce',
	IMPERIAL_STONE: 'stone',
	METRIC_MILLIGRAM: 'milligram',
	METRIC_GRAM: 'gram',
	METRIC_KILOGRAM: 'kilogram',
}
const POUND = 'IMPERIAL_POUND'
// A custom unit that means the pound, by its name or abbreviation: "lb", "lbs.", "Per pound"…
const CUSTOM_POUND = /^(per\s+)?(lbs?|pounds?)\.?$/i
const SOLD_ONLINE = 'online orders sell by the item or by the pound'

type Unit = z.infer<typeof measurementUnit>['measurement_unit_data']['measurement_unit']

function isPound(unit: Unit) {
	if (unit.weight_unit === POUND) return true
	const names = [unit.custom_unit?.name, unit.custom_unit?.abbreviation]
	return names.some(n => n && CUSTOM_POUND.test(n.trim()))
}

// Why a variation priced per this unit can't be sold online
function unitReason(unit: Unit | undefined, unitId: string) {
	if (!unit) return `Priced per a unit Square didn't list (${unitId}); ${SOLD_ONLINE}`
	if (unit.custom_unit?.name) return `Priced per "${unit.custom_unit.name}"; ${SOLD_ONLINE}`
	const name = unit.weight_unit && UNIT_NAMES[unit.weight_unit]
	return `Priced per ${name ?? 'a unit other than the pound'}; ${SOLD_ONLINE}`
}

export function buildSnapshot(rawObjects: unknown[], config: SnapshotConfig, now = new Date()): Snapshot {
	// Dispatch on type so an object we use that doesn't parse throws, rather than being skipped.
	const squareItems: z.infer<typeof item>[] = []
	const imageUrls = new Map<string, string>()
	const units = new Map<string, Unit>()
	const categoryNames = new Map<string, string>()
	for (const raw of rawObjects) {
		const { type } = anyObject.parse(raw)
		if (type === 'ITEM') squareItems.push(item.parse(raw))
		else if (type === 'IMAGE') {
			const img = image.parse(raw)
			if (img.image_data.url) imageUrls.set(img.id, img.image_data.url)
		} else if (type === 'MEASUREMENT_UNIT') {
			const unit = measurementUnit.parse(raw)
			units.set(unit.id, unit.measurement_unit_data.measurement_unit)
		} else if (type === 'CATEGORY') {
			const c = category.parse(raw)
			const name = c.category_data.name?.trim()
			if (!c.is_deleted && name) categoryNames.set(c.id, name)
		}
	}
	const categoryOf = (data: z.infer<typeof item>['item_data']) => {
		const id = data.reporting_category?.id ?? data.categories?.[0]?.id ?? data.category_id
		return (id && categoryNames.get(id)) || null
	}

	const kept: (Omit<MenuRow, 'sort'> & { ordinal: number })[] = []
	const excluded: Excluded[] = []

	for (const it of squareItems) {
		const data = it.item_data
		if (it.is_deleted || !data.name) continue
		const itemName = data.name
		const description = (data.description_plaintext ?? data.description ?? '').trim() || null
		const itemCategory = categoryOf(data)

		for (const v of data.variations ?? []) {
			if (v.is_deleted) continue
			const vd = v.item_variation_data
			const variationName = vd.name ?? ''

			// The variation's own value wins over the item's; unset on both means not orderable. Items
			// nobody marked for online ordering aren't listed as excluded: that's most of the catalog.
			const orderable =
				attribute(v, config.orderableAttributeId)?.boolean_value ??
				attribute(it, config.orderableAttributeId)?.boolean_value ??
				false
			if (!orderable) continue
			const exclude = (reason: string) => excluded.push({ itemName, variationName, reason })

			if (data.is_archived) {
				exclude('The item is archived')
				continue
			}
			if (!presentAt(it, config.locationId) || !presentAt(v, config.locationId)) {
				exclude('Not available at the Online orders location')
				continue
			}

			const rawMax = numberOf(v, config.maxQtyAttributeId) ?? numberOf(it, config.maxQtyAttributeId)
			const maxQty = rawMax === undefined ? null : Math.floor(rawMax)
			if (maxQty !== null && maxQty <= 0) {
				exclude('Max per online order is 0')
				continue
			}

			// A location override can change the price; variable pricing has no price to charge from.
			const override = vd.location_overrides?.find(lo => lo.location_id === config.locationId)
			const pricingType = override?.pricing_type ?? vd.pricing_type
			const price = override?.price_money ?? vd.price_money
			if (pricingType === 'VARIABLE_PRICING') {
				exclude('Uses variable pricing')
				continue
			}
			if (!price || price.amount <= 0) {
				exclude('Has no price')
				continue
			}

			let pricing: MenuRow['pricing'] = 'fixed'
			let avgWeightLb: number | null = null
			if (vd.measurement_unit_id) {
				const unit = units.get(vd.measurement_unit_id)
				if (!unit || !isPound(unit)) {
					exclude(unitReason(unit, vd.measurement_unit_id))
					continue
				}
				const avg = numberOf(v, config.avgWeightAttributeId) ?? numberOf(it, config.avgWeightAttributeId)
				if (avg === undefined || avg <= 0) {
					exclude('Priced by the pound but has no average weight')
					continue
				}
				pricing = 'per_lb'
				avgWeightLb = Math.round(avg * 100) / 100
			}

			// Sold out stays on the menu, labelled; sold_out_valid_until ends it automatically.
			const soldOut =
				!!override?.sold_out && !(override.sold_out_valid_until && new Date(override.sold_out_valid_until) <= now)

			kept.push({
				squareItemId: it.id,
				squareVariationId: v.id,
				itemName,
				variationName,
				category: itemCategory,
				description,
				imageUrls: (data.image_ids ?? []).flatMap(id => imageUrls.get(id) ?? []),
				pricing,
				unitPriceCents: price.amount,
				avgWeightLb,
				estPriceCents: avgWeightLb === null ? price.amount : Math.round(price.amount * avgWeightLb),
				maxQty,
				soldOut,
				ordinal: vd.ordinal ?? Number.MAX_SAFE_INTEGER,
			})
		}
	}

	// By category (alphabetical, uncategorized last), then items by name, then variations in
	// Square's order.
	const categoryKey = (c: string | null) => (c === null ? '\uffff' : c)
	kept.sort(
		(a, b) =>
			categoryKey(a.category).localeCompare(categoryKey(b.category)) ||
			a.itemName.localeCompare(b.itemName) ||
			a.squareItemId.localeCompare(b.squareItemId) ||
			a.ordinal - b.ordinal ||
			a.variationName.localeCompare(b.variationName),
	)
	excluded.sort((a, b) => a.itemName.localeCompare(b.itemName) || a.variationName.localeCompare(b.variationName))
	return { rows: kept.map(({ ordinal: _ordinal, ...row }, sort) => ({ ...row, sort })), excluded }
}
