// POST /api/contact, from the contact form on the site's /contact page. HTTP only: validate, call
// the service (through ContactDeps, so tests can swap it), map errors to statuses.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { clientIp } from '../client-ip.js'
import { readBody, respond } from '../form-response.js'
import { RateLimiter } from '../rateLimit.js'
import { contactInput, type ContactMessage } from './contact.dto.js'
import { ContactError, NOT_SET_UP_MESSAGE } from './contact.service.js'

const MAX_BODY_BYTES = 16 * 1024
const MESSAGES_PER_WINDOW = 5
const RATE_WINDOW_MS = 10 * 60_000

const SENT_MESSAGE = "Thanks! Your message is on its way. We'll get back to you soon."
const SENT_PAGE = '/message-sent'
const RATE_LIMITED_MESSAGE = 'Too many messages from here. Please try again later.'
const INVALID_MESSAGE = 'Invalid request'

export interface ContactDeps {
	// Throws ContactError when it can't be sent
	send: (message: ContactMessage) => Promise<void>
	limiter?: RateLimiter
}

export function contactRoutes(contact: ContactDeps | undefined) {
	const routes = new Hono()
	const limiter = contact?.limiter ?? new RateLimiter(MESSAGES_PER_WINDOW, RATE_WINDOW_MS)

	routes.post('/contact', bodyLimit({ maxSize: MAX_BODY_BYTES }), async c => {
		if (!contact) return respond(c, 503, NOT_SET_UP_MESSAGE)
		if (!limiter.allow(clientIp(c))) return respond(c, 429, RATE_LIMITED_MESSAGE)

		const parsed = contactInput.safeParse(await readBody(c))
		if (!parsed.success) return respond(c, 400, parsed.error.issues[0]?.message ?? INVALID_MESSAGE)

		const { website, ...message } = parsed.data
		// A bot gets the same answer as a person, so it can't tell it was caught
		if (!website) {
			try {
				await contact.send(message)
			} catch (err) {
				if (err instanceof ContactError) return respond(c, err.status, err.message)
				throw err
			}
		}
		return respond(c, 200, SENT_MESSAGE, SENT_PAGE)
	})

	return routes
}
