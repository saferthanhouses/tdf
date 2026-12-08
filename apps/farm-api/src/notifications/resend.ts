// Sending email through Resend (POST /emails). The idempotency key makes a repeat within 24 hours
// return the first send's answer instead of sending again. Errors never include the API key.
import type { EmailSettings } from './notification.config.js'
import type { SendEmail } from './notification.dto.js'

const RESEND_URL = 'https://api.resend.com/emails'
const TIMEOUT_MS = 15_000
// Answers that will never succeed as sent: invalid fields (400), missing fields or a bad
// attachment (422). Everything else (a bad key, an unverified domain, quotas, server errors) can be
// fixed or wait, so it's retried.
const REJECTED_STATUSES = [400, 422]

export function resendSender(settings: EmailSettings, fetch = globalThis.fetch): SendEmail {
	return async (message, idempotencyKey) => {
		let res: Response
		try {
			res = await fetch(RESEND_URL, {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${settings.resendApiKey}`,
					'Content-Type': 'application/json',
					'Idempotency-Key': idempotencyKey,
				},
				body: JSON.stringify({
					from: settings.from,
					to: [message.to],
					reply_to: message.replyTo ?? settings.ownerEmail,
					subject: message.subject,
					html: message.html,
					text: message.text,
					...(message.attachments?.length && { attachments: message.attachments }),
					...(message.headers && { headers: message.headers }),
				}),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			})
		} catch (err) {
			return { outcome: 'retry', detail: `no answer from Resend (${(err as Error).message})` }
		}

		const body = (await res.json().catch(() => ({}))) as {
			id?: string
			name?: string
			message?: string
		}
		if (res.ok) return { outcome: 'sent', providerId: body.id ?? null }

		const detail = `Resend HTTP ${res.status} ${body.name ?? ''}: ${body.message ?? ''}`.trim()
		// 409 invalid_idempotent_request: the same key with a different message. Messages are
		// rendered the same way every time, so this means the order changed after a first send.
		const rejected =
			REJECTED_STATUSES.includes(res.status) || body.name === 'invalid_idempotent_request'
		return { outcome: rejected ? 'rejected' : 'retry', detail }
	}
}
