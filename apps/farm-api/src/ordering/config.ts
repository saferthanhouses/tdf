// Settings for customer ordering in the public farm-api. Off unless ONLINE_ORDERING_ENABLED=true.
// Orders need Square: the live sold-out check and the deposit (the token needs ITEMS_READ and
// PAYMENTS_WRITE), and the application ID for the card form in the browser. Without them orders are
// refused rather than placed unchecked or unpaid. Empty means unset.
import type { SquareEnvironment } from '../square/client.js'

export interface OrderingSquare {
	token: string
	environment: SquareEnvironment
	locationId: string // the Online orders location: deposits are charged here
	applicationId: string // public: the Web Payments SDK needs it in the browser
}

export type OrderingSettings = { enabled: false } | { enabled: true; square: OrderingSquare | { missing: string[] } }

const REQUIRED = ['SQUARE_ACCESS_TOKEN', 'SQUARE_ONLINE_LOCATION_ID', 'SQUARE_APPLICATION_ID']

export function loadOrderingConfig(env: NodeJS.ProcessEnv = process.env): OrderingSettings {
	const value = (key: string) => env[key]?.trim() || undefined

	const flag = value('ONLINE_ORDERING_ENABLED') ?? 'false'
	if (flag !== 'true' && flag !== 'false') throw new Error('ONLINE_ORDERING_ENABLED must be true or false')
	if (flag === 'false') return { enabled: false }

	const environment = value('SQUARE_ENV') ?? 'production'
	if (environment !== 'production' && environment !== 'sandbox') throw new Error('SQUARE_ENV must be production or sandbox')
	const missing = REQUIRED.filter(k => !value(k))
	return {
		enabled: true,
		square: missing.length
			? { missing }
			: {
					token: value('SQUARE_ACCESS_TOKEN')!,
					environment,
					locationId: value('SQUARE_ONLINE_LOCATION_ID')!,
					applicationId: value('SQUARE_APPLICATION_ID')!,
				},
	}
}

// What the order page needs to show Square's card form.
export const paymentsForBrowser = (square: OrderingSquare) => ({
	applicationId: square.applicationId,
	locationId: square.locationId,
	sdkUrl: square.environment === 'sandbox' ? 'https://sandbox.web.squarecdn.com/v1/square.js' : 'https://web.squarecdn.com/v1/square.js',
})
export type BrowserPayments = ReturnType<typeof paymentsForBrowser>
