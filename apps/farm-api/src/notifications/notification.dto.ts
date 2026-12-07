// The messages this feature sends, and what a sender reports back. Provider shapes (Resend, ntfy)
// stay in their adapters.

export interface EmailMessage {
	to: string
	subject: string
	html: string
	text: string
	// Base64 content; the provider works out the type from the filename
	attachments?: { filename: string; content: string }[]
}

export interface PushMessage {
	title: string // ASCII: it travels in an HTTP header
	body: string
	tags?: string[]
}

export type SendResult =
	| { outcome: 'sent'; providerId: string | null }
	// Worth trying again later: no answer, a rate limit, a server error or a setup problem
	| { outcome: 'retry'; detail: string }
	// Will never work as sent (e.g. an invalid address): stop trying
	| { outcome: 'rejected'; detail: string }

// Each takes a key that's the same every time the same message is sent, so a provider that
// supports idempotency can drop repeats.
export type SendEmail = (message: EmailMessage, idempotencyKey: string) => Promise<SendResult>
export type SendPush = (message: PushMessage) => Promise<SendResult>
