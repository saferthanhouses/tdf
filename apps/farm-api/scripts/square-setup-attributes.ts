// One-time setup: creates the custom attributes the online-order menu reads, so they can be edited on
// each item's Edit Item page in the Square Dashboard. Safe to re-run: an attribute that already
// exists is left as it is. Needs a token with ITEMS_WRITE (farm-api itself only reads).
//
//   npm run farm:square:setup        (from the repo root, with SQUARE_* in .env.dev)
import { z } from 'zod'
import { squareClient } from '../src/square/client.js'

const visibility = {
	allowed_object_types: ['ITEM', 'ITEM_VARIATION'],
	// Editable on the Edit Item page in the Dashboard, and by other apps
	seller_visibility: 'SELLER_VISIBILITY_READ_WRITE_VALUES',
	app_visibility: 'APP_VISIBILITY_READ_WRITE_VALUES',
}

const definitions: { envVar: string; data: Record<string, unknown> & { key: string } }[] = [
	{
		envVar: 'SQUARE_ATTR_ORDERABLE_ID',
		data: {
			key: 'online_orderable',
			type: 'BOOLEAN',
			name: 'Available to order online',
			description: "Include in the next run's online menu. Set it on a variation to override the item's setting.",
			...visibility,
		},
	},
	{
		envVar: 'SQUARE_ATTR_MAXQTY_ID',
		data: {
			key: 'max_qty',
			type: 'NUMBER',
			number_config: { precision: 0 },
			name: 'Max per online order',
			description: "Max per online order. Leave blank for no limit. 0 means it can't be ordered online.",
			...visibility,
		},
	},
	{
		envVar: 'SQUARE_ATTR_AVGWEIGHT_ID',
		data: {
			key: 'avg_weight_lb',
			type: 'NUMBER',
			number_config: { precision: 2 },
			name: 'Avg weight (lb) for online estimate',
			description: 'Only for items priced by the pound: the usual weight, used to estimate the price online.',
			...visibility,
		},
	},
]

const env = z
	.object({ SQUARE_ACCESS_TOKEN: z.string().min(1), SQUARE_ENV: z.enum(['production', 'sandbox']).default('production') })
	.safeParse(process.env)
if (!env.success) {
	console.error('Set SQUARE_ACCESS_TOKEN (and SQUARE_ENV for sandbox) in .env.dev')
	process.exit(1)
}

try {
	const square = squareClient({ token: env.data.SQUARE_ACCESS_TOKEN, environment: env.data.SQUARE_ENV })
	const existing = (await square.listCatalog(['CUSTOM_ATTRIBUTE_DEFINITION'])) as {
		id: string
		custom_attribute_definition_data?: { key?: string }
	}[]

	const ids: string[] = []
	for (const { envVar, data } of definitions) {
		const found = existing.find(o => o.custom_attribute_definition_data?.key === data.key)
		if (found) {
			console.log(`${data.key}: already exists (${found.id}), not changed`)
			ids.push(`${envVar}=${found.id}`)
			continue
		}
		const res = await square.upsertCatalogObject({
			type: 'CUSTOM_ATTRIBUTE_DEFINITION',
			id: `#${data.key}`,
			custom_attribute_definition_data: data,
		})
		const id = (res.catalog_object as { id: string }).id
		console.log(`${data.key}: created (${id})`)
		ids.push(`${envVar}=${id}`)
	}

	console.log(`\nAdd these to the env file (.env.dev locally; farm_square in terraform.tfvars for the Droplet):\n${ids.join('\n')}`)
} catch (err) {
	console.error(`Setup failed: ${err instanceof Error ? err.message : err}`)
	process.exit(1)
}
