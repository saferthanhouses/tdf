// The emails this feature sends, and what the sender reports back. Resend's own shapes stay in its
// adapter.

export interface EmailMessage {
	to: string
	subject: string
	html: string
	text: string
	// Where replies go. Defaults to the farm's own address (ownerEmail).
	replyTo?: string
	// Extra headers, e.g. List-Unsubscribe on farm updates
	headers?: Record<string, string>
	// Base64 content; the provider works out the type from the filename
	attachments?: { filename: string; content: string }[]
}

export type SendResult =
	| { outcome: 'sent'; providerId: string | null }
	// Worth trying again later: no answer, a rate limit, a server error or a setup problem
	| { outcome: 'retry'; detail: string }
	// Will never work as sent (e.g. an invalid address): stop trying
	| { outcome: 'rejected'; detail: string }

// Takes a key that's the same every time the same email is sent, so the provider can drop repeats.
export type SendEmail = (message: EmailMessage, idempotencyKey: string) => Promise<SendResult>
