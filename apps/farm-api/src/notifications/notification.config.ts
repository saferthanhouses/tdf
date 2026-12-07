// Settings for messages about orders. Both channels are optional: without email settings the
// customer emails are skipped, without ntfy the owner's alerts are; orders still go through. Empty
// means unset.

const EMAIL_SETTINGS = ['RESEND_API_KEY', 'EMAIL_FROM', 'OWNER_EMAIL']
const NTFY_URL_ERROR = 'NTFY_URL must be the full topic URL, e.g. https://ntfy.sh/your-topic'

export interface EmailSettings {
	resendApiKey: string
	from: string // "Thistledown Farm <orders@example.com>"
	replyTo: string // the owner: customers reply to change or cancel
}

export interface NtfySettings {
	topicUrl: string
	token?: string // for a server that needs an access token
}

export interface NotificationSettings {
	email: EmailSettings | { missing: string[] }
	ntfy: NtfySettings | null
}

export function loadNotificationConfig(env: NodeJS.ProcessEnv = process.env): NotificationSettings {
	const value = (key: string) => env[key]?.trim() || undefined

	// All three or none: a half-set channel is reported, not half-used.
	const missing = EMAIL_SETTINGS.filter(k => !value(k))
	const email: NotificationSettings['email'] = missing.length
		? { missing }
		: {
				resendApiKey: value('RESEND_API_KEY')!,
				from: value('EMAIL_FROM')!,
				replyTo: value('OWNER_EMAIL')!,
			}

	const topicUrl = value('NTFY_URL')
	if (topicUrl && !/^https?:\/\/[^/]+\/[^/?#]+$/.test(topicUrl)) throw new Error(NTFY_URL_ERROR)
	const ntfy = topicUrl ? { topicUrl, token: value('NTFY_TOKEN') } : null

	return { email, ntfy }
}
