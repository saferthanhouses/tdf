// The customer ordering routes, mounted under /api: GET /order-menu and POST /orders. HTTP only:
// validate the request, call the service (through OrderingDeps, so tests can swap it), map errors.
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { clientIp } from '../client-ip.js'
import { RateLimiter } from '../rateLimit.js'
import {
	orderInput,
	type BrowserPayments,
	type OrderInput,
	type OrderMenu,
	type PlacedOrder,
} from './order.dto.js'
import { OrderError } from './order.service.js'

const MAX_BODY_BYTES = 32 * 1024
const ORDERS_PER_WINDOW = 20
const RATE_WINDOW_MS = 10 * 60_000

// Off unless enabled.
export interface OrderingDeps {
	enabled: boolean
	// For Square's card form on the page; null when Square isn't set up (orders are refused then)
	payments: BrowserPayments | null
	menu: () => Promise<OrderMenu>
	// Throws OrderError when a rule is broken
	place: (input: OrderInput) => Promise<PlacedOrder>
	limiter?: RateLimiter
}

export function orderRoutes(ordering: OrderingDeps | undefined) {
	const routes = new Hono()
	const limiter = ordering?.limiter ?? new RateLimiter(ORDERS_PER_WINDOW, RATE_WINDOW_MS)

	// What /order shows: the open run with its stops and menu, or none. Never cached: sold-out
	// status and the deadline change.
	routes.get('/order-menu', async c => {
		c.header('Cache-Control', 'no-store')
		if (!ordering?.enabled) return c.json({ enabled: false, run: null })
		return c.json({ enabled: true, payments: ordering.payments, ...(await ordering.menu()) })
	})

	routes.post('/orders', bodyLimit({ maxSize: MAX_BODY_BYTES }), async c => {
		if (!ordering?.enabled) {
			return c.json({ error: "Online ordering isn't open yet.", code: 'ordering_disabled' }, 503)
		}
		if (!limiter.allow(clientIp(c))) {
			return c.json(
				{ error: 'Too many orders from here. Please try again later.', code: 'rate_limited' },
				429,
			)
		}
		const parsed = orderInput.safeParse(await c.req.json().catch(() => null))
		if (!parsed.success) {
			const issue = parsed.error.issues[0]
			return c.json(
				{ error: issue?.message ?? 'Invalid order', code: 'invalid', field: issue?.path.join('.') },
				422,
			)
		}
		try {
			return c.json(await ordering.place(parsed.data), 201)
		} catch (err) {
			if (err instanceof OrderError)
				return c.json({ error: err.message, code: err.code, ...err.details }, err.status)
			throw err
		}
	})

	return routes
}
