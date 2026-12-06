// Settings for customer ordering in the public farm-api. Off unless ONLINE_ORDERING_ENABLED=true, so
// it can be deployed before payments exist. Orders need Square (a live sold-out check); without it
// they're refused rather than placed unchecked. Empty means unset.
import type { SquareEnvironment } from '../square/client.js'

export type OrderingSettings =
	| { enabled: false }
	| { enabled: true; square: { token: string; environment: SquareEnvironment; locationId: string } | { missing: string[] } }

export function loadOrderingConfig(env: NodeJS.ProcessEnv = process.env): OrderingSettings {
	const value = (key: string) => env[key]?.trim() || undefined

	const flag = value('ONLINE_ORDERING_ENABLED') ?? 'false'
	if (flag !== 'true' && flag !== 'false') throw new Error('ONLINE_ORDERING_ENABLED must be true or false')
	if (flag === 'false') return { enabled: false }

	const environment = value('SQUARE_ENV') ?? 'production'
	if (environment !== 'production' && environment !== 'sandbox') throw new Error('SQUARE_ENV must be production or sandbox')
	const missing = ['SQUARE_ACCESS_TOKEN', 'SQUARE_ONLINE_LOCATION_ID'].filter(k => !value(k))
	return {
		enabled: true,
		square: missing.length
			? { missing }
			: { token: value('SQUARE_ACCESS_TOKEN')!, environment, locationId: value('SQUARE_ONLINE_LOCATION_ID')! },
	}
}
