// Settings for the admin (admin.ts). Square settings are optional so runs and stops can be managed
// before Square is set up; "Open ordering" then says which ones are missing. Empty means unset.
import type { SnapshotConfig } from '../menu/snapshot.js'
import type { SquareEnvironment } from '../square/client.js'
import { loadUpdateConfig } from '../updates/update.config.js'

export type SquareSettings =
	| { ok: true; token: string; environment: SquareEnvironment; snapshot: SnapshotConfig }
	| { ok: false; missing: string[] }

const SQUARE_KEYS = [
	'SQUARE_ACCESS_TOKEN',
	'SQUARE_ONLINE_LOCATION_ID',
	'SQUARE_ATTR_ORDERABLE_ID',
	'SQUARE_ATTR_MAXQTY_ID',
	'SQUARE_ATTR_AVGWEIGHT_ID',
] as const

export function loadAdminConfig(env: NodeJS.ProcessEnv = process.env) {
	const value = (key: string) => env[key]?.trim() || undefined

	const port = Number(value('ADMIN_PORT') ?? 3003)
	if (!Number.isInteger(port) || port < 1 || port > 65535)
		throw new Error('ADMIN_PORT must be a port number')

	const deposit = value('DEFAULT_DEPOSIT_CENTS')
	const defaultDepositCents = deposit === undefined ? undefined : Number(deposit)
	if (
		defaultDepositCents !== undefined &&
		!(Number.isInteger(defaultDepositCents) && defaultDepositCents > 0)
	) {
		throw new Error('DEFAULT_DEPOSIT_CENTS must be a whole number of cents, e.g. 2500')
	}

	const environment = value('SQUARE_ENV') ?? 'production'
	if (environment !== 'production' && environment !== 'sandbox')
		throw new Error('SQUARE_ENV must be production or sandbox')

	const missing = SQUARE_KEYS.filter(k => !value(k))
	const square: SquareSettings = missing.length
		? { ok: false, missing }
		: {
				ok: true,
				token: value('SQUARE_ACCESS_TOKEN')!,
				environment,
				snapshot: {
					locationId: value('SQUARE_ONLINE_LOCATION_ID')!,
					orderableAttributeId: value('SQUARE_ATTR_ORDERABLE_ID')!,
					maxQtyAttributeId: value('SQUARE_ATTR_MAXQTY_ID')!,
					avgWeightAttributeId: value('SQUARE_ATTR_AVGWEIGHT_ID')!,
				},
			}

	// For farm updates' preview (the logo); optional
	const updates = loadUpdateConfig(env)
	const siteUrl = 'missing' in updates ? null : updates.siteUrl

	return { port, defaultDepositCents, square, siteUrl }
}
