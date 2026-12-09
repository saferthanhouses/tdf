// The site's farm updates signup form and unsubscribe page: HTTP only.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { clientIp } from '../client-ip.js'
import { readBody, respond } from '../form-response.js'
import type { RateLimiter } from '../rateLimit.js'
import { signup, unsubscribeToken, type Signup } from './subscriber.dto.js'

const BODY_LIMIT = 4 * 1024
const TOO_MANY = 'Too many signups from here. Please try again later.'
const INVALID = 'Invalid request'
const SUBSCRIBED = "Thanks! You're on the list."
const INCOMPLETE_LINK =
	"That unsubscribe link isn't complete. Please email us and we'll take you off the list."
const NOT_FOUND =
	"We couldn't find that subscription. Please email us and we'll take you off the list."
const UNSUBSCRIBED = "You're unsubscribed. You won't get any more emails from us."

export interface SubscriberDeps {
	subscribe: (signup: Signup) => Promise<void>
	// False if no email of ours has this token.
	unsubscribe: (token: string) => Promise<boolean>
	limiter: RateLimiter
}

export function subscriberRoutes({ subscribe, unsubscribe, limiter }: SubscriberDeps) {
	const routes = new Hono()

	routes.post('/subscribe', bodyLimit({ maxSize: BODY_LIMIT }), async c => {
		if (!limiter.allow(clientIp(c))) return respond(c, 429, TOO_MANY)

		const parsed = signup.safeParse(await readBody(c))
		if (!parsed.success) {
			const message = parsed.error.issues.find(i => i.path[0] === 'email')?.message ?? INVALID
			return respond(c, 400, message)
		}

		const { email, source, website } = parsed.data
		// Same answer whether it's new, already subscribed or a bot, so the form can't be used to
		// find out who is on the list.
		if (!website) await subscribe({ email, source })
		return respond(c, 200, SUBSCRIBED, '/subscribed')
	})

	// POST only: email scanners open every link in a message, so a GET would unsubscribe people
	// by accident. Our emails link to the site's /unsubscribe?token=… page, which posts here. The
	// token can also be in the URL, for mail clients' own unsubscribe button (RFC 8058 one-click:
	// List-Unsubscribe: <https://…/api/unsubscribe?token=…> with List-Unsubscribe-Post).
	// Tokens are random UUIDs, so there's nothing to guess and no rate limit.
	routes.post('/unsubscribe', bodyLimit({ maxSize: BODY_LIMIT }), async c => {
		const body = await readBody(c)
		const parsed = unsubscribeToken.safeParse(c.req.query('token') ?? body.token)
		if (!parsed.success) return respond(c, 400, INCOMPLETE_LINK)
		if (!(await unsubscribe(parsed.data))) return respond(c, 404, NOT_FOUND)
		return respond(c, 200, UNSUBSCRIBED)
	})

	return routes
}
