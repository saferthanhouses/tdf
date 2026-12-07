// Push notifications to the owner's phone through ntfy (https://ntfy.sh, or a self-hosted server):
// a POST to the topic URL. Anyone who knows a topic on a public server can read it, so use a long
// random topic name, and keep customer details out of the message.
import type { NtfySettings } from './notification.config.js'
import type { SendPush } from './notification.dto.js'

const TIMEOUT_MS = 15_000

export function ntfySender(settings: NtfySettings, fetch = globalThis.fetch): SendPush {
	return async message => {
		let res: Response
		try {
			res = await fetch(settings.topicUrl, {
				method: 'POST',
				headers: {
					Title: message.title,
					...(message.tags?.length && { Tags: message.tags.join(',') }),
					...(settings.token && { Authorization: `Bearer ${settings.token}` }),
				},
				body: message.body,
				signal: AbortSignal.timeout(TIMEOUT_MS),
			})
		} catch (err) {
			return { outcome: 'retry', detail: `no answer from ntfy (${(err as Error).message})` }
		}

		const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string }
		if (res.ok) return { outcome: 'sent', providerId: body.id ?? null }
		const detail = `ntfy HTTP ${res.status}: ${body.error ?? ''}`.trim()
		// A bad request won't get better; auth, rate limits and server errors can.
		return { outcome: res.status === 400 ? 'rejected' : 'retry', detail }
	}
}
