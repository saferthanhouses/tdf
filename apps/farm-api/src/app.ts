import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { contactRoutes, type ContactDeps } from './contact/contact.controller.js'
import { orderRoutes, type OrderingDeps } from './orders/order.controller.js'
import { RateLimiter } from './rateLimit.js'
import { webhookRoutes, type WebhookDeps } from './sold-out/sold-out.controller.js'
import { subscriberRoutes } from './subscribers/subscriber.controller.js'
import type { Signup } from './subscribers/subscriber.dto.js'

export type { ContactDeps, OrderingDeps, Signup }

// Public API for the farm website, served under /api on the site's own domain (see the Caddyfile),
// so the site's forms can post here without CORS.

export interface Deps {
	// The farm updates list (src/subscribers)
	subscribe: (signup: Signup) => Promise<void>
	// False if no email of ours has this token.
	unsubscribe: (token: string) => Promise<boolean>
	limiter?: RateLimiter
	// Customer ordering (src/orders)
	ordering?: OrderingDeps
	// Square's catalog webhook (src/sold-out); without it the route answers 404
	squareWebhook?: WebhookDeps
	// The contact form (src/contact); without it the form says it isn't working
	contact?: ContactDeps
}

export function createApp({
	subscribe,
	unsubscribe,
	limiter = new RateLimiter(10, 10 * 60_000),
	ordering,
	squareWebhook,
	contact,
}: Deps) {
	const app = new Hono().basePath('/api')

	app.get('/health', c => c.json({ ok: true }))

	app.route('/', orderRoutes(ordering))
	app.route('/', webhookRoutes(squareWebhook))
	app.route('/', contactRoutes(contact))
	app.route('/', subscriberRoutes({ subscribe, unsubscribe, limiter }))

	app.onError((err, c) => {
		if (err instanceof HTTPException) return c.json({ error: err.message }, err.status)
		console.error(err)
		return c.json({ error: 'Something went wrong. Please try again.' }, 500)
	})

	return app
}
