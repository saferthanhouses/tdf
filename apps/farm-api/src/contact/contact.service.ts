// Sending a contact form message to the farm. Sent straight away rather than through the outbox,
// so the visitor knows whether it went: if it didn't, they're asked to email instead.
import { createHash } from 'node:crypto'
import type { SendEmail } from '../notifications/notification.dto.js'
import type { ContactMessage } from './contact.dto.js'
import { toContactEmail } from './contact.mapper.js'

export const NOT_SET_UP_MESSAGE =
	"Our contact form isn't working right now. Please email us instead."
export const SEND_FAILED_MESSAGE =
	"Sorry, we couldn't send your message. Please try again, or email us instead."

export class ContactError extends Error {
	constructor(
		readonly status: 502 | 503,
		message: string,
	) {
		super(message)
	}
}

export interface ContactSender {
	// Null when email isn't set up
	sendEmail: SendEmail | null
	ownerEmail: string | null
}

// The same message twice within a day (a double-click, a resubmitted form) is one email: the
// provider drops repeats of an idempotency key.
function idempotencyKey(message: ContactMessage) {
	const hash = createHash('sha256')
		.update([message.email, message.name, message.message].join('\n'))
		.digest('hex')
	return `contact-${hash.slice(0, 32)}`
}

// Throws ContactError when the message can't be sent.
export async function sendContactMessage(
	message: ContactMessage,
	{ sendEmail, ownerEmail }: ContactSender,
): Promise<void> {
	if (!sendEmail || !ownerEmail) throw new ContactError(503, NOT_SET_UP_MESSAGE)

	const result = await sendEmail(toContactEmail(message, ownerEmail), idempotencyKey(message))
	if (result.outcome !== 'sent') {
		// Never log the message itself: it's the visitor's
		console.error(`contact form email not sent (${result.outcome}): ${result.detail}`)
		throw new ContactError(502, SEND_FAILED_MESSAGE)
	}
}
