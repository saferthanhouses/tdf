// Settings for emails about orders, sent through Resend. Optional: without them the emails are
// skipped and orders still go through. Empty means unset.

const EMAIL_SETTINGS = ['RESEND_API_KEY', 'EMAIL_FROM', 'OWNER_EMAIL']

export interface EmailSettings {
	resendApiKey: string
	from: string // "Thistledown Farm <orders@example.com>"
	// The farm's orders address: customers reply here to change or cancel, and the daily summary
	// is sent here
	ownerEmail: string
}

export type NotificationSettings = EmailSettings | { missing: string[] }

export function loadNotificationConfig(env: NodeJS.ProcessEnv = process.env): NotificationSettings {
	const value = (key: string) => env[key]?.trim() || undefined

	// All three or none: half-set settings are reported, not half-used.
	const missing = EMAIL_SETTINGS.filter(k => !value(k))
	if (missing.length) return { missing }
	return {
		resendApiKey: value('RESEND_API_KEY')!,
		from: value('EMAIL_FROM')!,
		ownerEmail: value('OWNER_EMAIL')!,
	}
}
