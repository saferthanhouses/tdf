// Settings for customer ordering in the public farm-api. Off unless ONLINE_ORDERING_ENABLED=true, so
// it can be deployed before payments exist. Orders need Square (a live sold-out check); without it
// they're refused rather than placed unchecked. Empty means unset.
import type { SquareEnvironment } from '../square/client.js'

const FLAG_ERROR = 'ONLINE_ORDERING_ENABLED must be true or false'
const SQUARE_ENV_ERROR = 'SQUARE_ENV must be production or sandbox'
const REQUIRED_SQUARE_SETTINGS = ['SQUARE_ACCESS_TOKEN', 'SQUARE_ONLINE_LOCATION_ID']

export interface OrderingSquare {
	token: string
	environment: SquareEnvironment
	locationId: string // the Online orders location
}

export type OrderingSettings =
	{ enabled: false } | { enabled: true; square: OrderingSquare | { missing: string[] } }

export function loadOrderingConfig(env: NodeJS.ProcessEnv = process.env): OrderingSettings {
	const value = (key: string) => env[key]?.trim() || undefined

	const flag = value('ONLINE_ORDERING_ENABLED') ?? 'false'
	if (flag !== 'true' && flag !== 'false') throw new Error(FLAG_ERROR)
	if (flag === 'false') return { enabled: false }

	const environment = value('SQUARE_ENV') ?? 'production'
	if (environment !== 'production' && environment !== 'sandbox') throw new Error(SQUARE_ENV_ERROR)

	// Ordering is on, but orders can't be placed without Square (the live sold-out check needs it).
	// Rather than refuse to start, which would also take down email signups, report what's missing:
	// index.ts logs it, and the order route refuses orders with "Online ordering isn't set up yet".
	const missing = REQUIRED_SQUARE_SETTINGS.filter(k => !value(k))
	const square: OrderingSquare | { missing: string[] } = missing.length
		? { missing }
		: {
				token: value('SQUARE_ACCESS_TOKEN')!,
				environment,
				locationId: value('SQUARE_ONLINE_LOCATION_ID')!,
			}

	return { enabled: true, square }
}
