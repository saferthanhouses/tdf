// Settings for Square's webhook, which tells farm-api the catalog changed so a sold-out toggle shows
// on /order within seconds instead of at the next 10-minute sync. Optional: without them the sync
// still runs every 10 minutes. Empty means unset.
const WEBHOOK_SETTINGS = ['SQUARE_WEBHOOK_SIGNATURE_KEY', 'SQUARE_WEBHOOK_URL']
const URL_ERROR = 'SQUARE_WEBHOOK_URL must be the full https URL Square posts to'

export interface WebhookSettings {
	signatureKey: string // from the webhook subscription in Square's Developer Dashboard
	// Exactly as entered in the subscription: Square signs the URL together with the body
	url: string
}

export function loadWebhookConfig(
	env: NodeJS.ProcessEnv = process.env,
): WebhookSettings | { missing: string[] } | null {
	const value = (key: string) => env[key]?.trim() || undefined
	const missing = WEBHOOK_SETTINGS.filter(k => !value(k))
	if (missing.length === WEBHOOK_SETTINGS.length) return null
	if (missing.length) return { missing }
	const url = value('SQUARE_WEBHOOK_URL')!
	if (!/^https:\/\/[^/\s]+\/\S*$/.test(url)) throw new Error(URL_ERROR)
	return { signatureKey: value('SQUARE_WEBHOOK_SIGNATURE_KEY')!, url }
}
