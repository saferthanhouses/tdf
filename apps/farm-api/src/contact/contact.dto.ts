// The contact form on the site's /contact page: what it posts.
import { z } from 'zod'

export const NAME_MAX = 100
export const EMAIL_MAX = 254
export const MESSAGE_MAX = 5000

const NAME_REQUIRED = 'Please enter your name'
const EMAIL_INVALID = 'Please enter a valid email address'
const MESSAGE_REQUIRED = 'Please write a message'

export const contactInput = z.object({
	name: z
		.string({ error: NAME_REQUIRED })
		.trim()
		.min(1, NAME_REQUIRED)
		.max(NAME_MAX, 'That name is too long'),
	email: z
		.string({ error: EMAIL_INVALID })
		.trim()
		.max(EMAIL_MAX, 'That email address is too long')
		.pipe(z.email(EMAIL_INVALID)),
	message: z
		.string({ error: MESSAGE_REQUIRED })
		.trim()
		.min(1, MESSAGE_REQUIRED)
		.max(MESSAGE_MAX, `Please keep your message under ${MESSAGE_MAX} characters`),
	// Honeypot: hidden from people, so only bots fill it in.
	website: z.string().optional(),
})

export type ContactInput = z.infer<typeof contactInput>

// A message from a person (the honeypot is the controller's business)
export type ContactMessage = Omit<ContactInput, 'website'>
