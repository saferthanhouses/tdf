import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildSnapshot } from './snapshot.js'

const catalog = JSON.parse(readFileSync(new URL('./fixtures/catalog.json', import.meta.url), 'utf8')).objects
const config = {
	locationId: 'ONLINE',
	orderableAttributeId: 'ORDERABLE_DEF',
	maxQtyAttributeId: 'MAXQTY_DEF',
	avgWeightAttributeId: 'AVGWT_DEF',
}
const now = new Date('2026-12-05T12:00:00Z')
const { rows, excluded } = buildSnapshot(catalog, config, now)
const row = (variationId: string) => rows.find(r => r.squareVariationId === variationId)
const reasonFor = (itemName: string, variationName: string) =>
	excluded.find(e => e.itemName === itemName && e.variationName === variationName)?.reason

test('kept variations: by category, items by name, variations in Square order; numbered so', () => {
	assert.deepEqual(
		rows.map(r => r.squareVariationId),
		['BROTH_QUART', 'POTPIE_INDIVIDUAL', 'POTPIE_FAMILY', 'LAMB_LEG', 'EGGS_DUCK', 'EGGS_QUAIL'],
	)
	assert.deepEqual(
		rows.map(r => r.sort),
		[0, 1, 2, 3, 4, 5],
	)
})

test("a variation's max_qty overrides the item's", () => {
	assert.equal(row('POTPIE_INDIVIDUAL')?.maxQty, 10)
	assert.equal(row('POTPIE_FAMILY')?.maxQty, 4)
})

test('an item-level flag alone makes its variations orderable', () => {
	assert.ok(row('POTPIE_INDIVIDUAL'))
})

test('a variation-level flag works without the item; unset is not orderable and not listed as excluded', () => {
	assert.ok(row('BROTH_QUART'))
	assert.equal(row('BROTH_PINT'), undefined)
	assert.equal(reasonFor('Bone Broth', 'Pint'), undefined)
	assert.equal(reasonFor('Blueberries', 'Pint'), undefined)
})

test('a variation can opt out of an orderable item', () => {
	assert.equal(row('LAMB_GROUND'), undefined)
	assert.equal(reasonFor('Leg of Lamb', 'Ground (1 lb)'), undefined)
})

test('max_qty: blank is no limit; 0 or negative is excluded', () => {
	assert.equal(row('EGGS_DUCK')?.maxQty, null)
	assert.equal(reasonFor('Eggs', 'Dozen'), 'Max per online order is 0')
	assert.equal(reasonFor('Eggs', 'Half dozen'), 'Max per online order is 0')
})

test('per lb with an average weight (from the item, via a prefixed key) is estimated', () => {
	assert.deepEqual(
		{ ...row('LAMB_LEG'), imageUrls: undefined, description: undefined },
		{
			squareItemId: 'LAMB',
			squareVariationId: 'LAMB_LEG',
			itemName: 'Leg of Lamb',
			variationName: 'Bone-in',
			category: 'Meat',
			description: undefined,
			imageUrls: undefined,
			pricing: 'per_lb',
			unitPriceCents: 1450,
			avgWeightLb: 4.5,
			estPriceCents: 6525,
			maxQty: null,
			soldOut: false,
			sort: 3,
		},
	)
})

test("category: the main one, else the first, else the old single one; uncategorized last", () => {
	assert.equal(row('LAMB_LEG')?.category, 'Meat', 'the main (reporting) category wins')
	assert.equal(row('BROTH_QUART')?.category, 'Farm Kitchen', 'the first of its categories')
	assert.equal(row('POTPIE_FAMILY')?.category, 'Farm Kitchen', 'the deprecated category_id')
	assert.equal(row('EGGS_DUCK')?.category, null, 'a deleted category is no category')
	assert.equal(rows.at(-1)?.category, null)
})

test('per lb without an average weight is excluded, with the reason', () => {
	assert.equal(reasonFor('Pork Shoulder', 'Per lb'), 'Priced by the pound but has no average weight')
})

test('a weight unit other than the pound is excluded', () => {
	assert.equal(
		reasonFor('Pork Shoulder', 'Per oz'),
		'Priced per ounce; online orders sell by the item or by the pound',
	)
})

// Units made in the Square Dashboard rather than its standard weights: a name, no weight type
test('a custom unit named for the pound is per lb; other units say which they are', () => {
	const variation = (id: string, unitId: string) => ({
		type: 'ITEM_VARIATION',
		id,
		present_at_all_locations: true,
		custom_attribute_values: {
			avg_weight_lb: { number_value: '3.5', custom_attribute_definition_id: 'AVGWT_DEF' },
		},
		item_variation_data: {
			name: id,
			pricing_type: 'FIXED_PRICING',
			price_money: { amount: 1200, currency: 'USD' },
			measurement_unit_id: unitId,
		},
	})
	const custom = (id: string, name: string, abbreviation?: string) => ({
		type: 'MEASUREMENT_UNIT',
		id,
		measurement_unit_data: {
			measurement_unit: { custom_unit: { name, abbreviation }, type: 'TYPE_CUSTOM' },
			precision: 2,
		},
	})
	const objects = [
		{
			type: 'ITEM',
			id: 'BEEF',
			present_at_all_locations: true,
			custom_attribute_values: {
				online_orderable: { boolean_value: true, custom_attribute_definition_id: 'ORDERABLE_DEF' },
			},
			item_data: {
				name: 'Beef',
				variations: [
					variation('BY_LB', 'U_LB'),
					variation('BY_POUND', 'U_POUND'),
					variation('BY_ABBREV', 'U_ABBREV'),
					variation('BY_DOZEN', 'U_DOZEN'),
					variation('BY_MISSING', 'U_GONE'),
				],
			},
		},
		custom('U_LB', 'lb'),
		custom('U_POUND', 'Per Pound'),
		custom('U_ABBREV', 'Weight', 'lbs.'),
		custom('U_DOZEN', 'dozen'),
	]
	const snapshot = buildSnapshot(objects, config, now)
	assert.deepEqual(
		snapshot.rows.map(r => [r.squareVariationId, r.pricing, r.avgWeightLb]),
		[
			['BY_ABBREV', 'per_lb', 3.5],
			['BY_LB', 'per_lb', 3.5],
			['BY_POUND', 'per_lb', 3.5],
		],
	)
	assert.deepEqual(
		snapshot.excluded.map(e => [e.variationName, e.reason]),
		[
			['BY_DOZEN', 'Priced per "dozen"; online orders sell by the item or by the pound'],
			[
				'BY_MISSING',
				"Priced per a unit Square didn't list (U_GONE); " +
					'online orders sell by the item or by the pound',
			],
		],
	)
})

test('variable pricing, no price, archived, not at the location: excluded with reasons', () => {
	assert.equal(reasonFor('Leg of Lamb', 'Whole lamb'), 'Uses variable pricing')
	assert.equal(reasonFor('Hand Pies', 'Each'), 'Has no price')
	assert.equal(reasonFor('Quiche', 'Whole'), 'The item is archived')
	assert.equal(reasonFor('Pekin Duck', 'Whole'), 'Not available at the Online orders location')
	assert.equal(reasonFor('Leg of Lamb', 'Shanks'), 'Not available at the Online orders location')
})

test('fixed prices: the Online orders override is used, estimate = price', () => {
	assert.equal(row('BROTH_QUART')?.unitPriceCents, 1500)
	assert.equal(row('BROTH_QUART')?.estPriceCents, 1500)
	assert.equal(row('BROTH_QUART')?.pricing, 'fixed')
	assert.equal(row('BROTH_QUART')?.avgWeightLb, null)
})

test('sold out only at the Online orders location, and only until sold_out_valid_until', () => {
	assert.equal(row('BROTH_QUART')?.soldOut, false) // sold out at the market only
	assert.equal(row('EGGS_DUCK')?.soldOut, true)
	assert.equal(row('EGGS_QUAIL')?.soldOut, false) // expired Dec 1
})

test('images resolve to URLs; descriptions trimmed, deprecated field as fallback', () => {
	assert.deepEqual(row('POTPIE_FAMILY')?.imageUrls, ['https://items-images.example/potpie.jpg'])
	assert.equal(row('POTPIE_FAMILY')?.description, 'Our own birds, in a butter crust.')
	assert.equal(row('BROTH_QUART')?.description, 'Old description field only')
	assert.equal(row('LAMB_LEG')?.description, null)
})

test('an empty catalog gives an empty snapshot', () => {
	assert.deepEqual(buildSnapshot([], config, now), { rows: [], excluded: [] })
})

test('an ITEM or MEASUREMENT_UNIT with an unexpected shape fails instead of being skipped', () => {
	assert.throws(() => buildSnapshot([{ type: 'ITEM', id: 'X', item_data: { name: 42 } }], config, now))
	assert.throws(() => buildSnapshot([{ type: 'MEASUREMENT_UNIT', id: 'U' }], config, now))
})
