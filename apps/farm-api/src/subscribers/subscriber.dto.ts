// The farm updates signup form and the unsubscribe link: request schemas, validated in the
// controller.
import { z } from 'zod'

export const signup = z.object({
	email: z
		.string()
		.trim()
		.toLowerCase()
		.max(254, 'That email address is too long')
		.pipe(z.email('Please enter a valid email address')),
	// The page the form is on. Ignored if it doesn't look like a path on this site.
	source: z
		.string()
		.max(255)
		.optional()
		.transform(s => (s && /^\/(?!\/)/.test(s) ? s : undefined)),
	// Honeypot: hidden from people, so only bots fill it in.
	website: z.string().optional(),
})

export type Signup = Pick<z.infer<typeof signup>, 'email' | 'source'>

// From the link in our emails: a subscriber's unsubscribe_token, or a farm update recipient's.
export const unsubscribeToken = z.uuid()
