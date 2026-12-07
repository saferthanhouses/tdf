import { serve } from '@hono/node-server'
import { createApp, type OrderingDeps } from './src/app.js'
import { db } from './src/db.js'
import { env } from './src/env.js'
import { loadOrderingConfig, paymentsForBrowser } from './src/orders/order.config.js'
import { currentMenu, OrderError, placeOrder } from './src/orders/order.service.js'
import { squareCharge } from './src/orders/payments.js'
import { squareSoldOutCheck } from './src/orders/sold-out.js'
import { squareClient } from './src/square/client.js'
import { subscribe, unsubscribe } from './src/subscribers.js'

const ordering = loadOrderingConfig()
let orderingDeps: OrderingDeps | undefined
if (ordering.enabled) {
	const square = 'missing' in ordering.square ? undefined : ordering.square
	const client = square && squareClient({ token: square.token, environment: square.environment })
	orderingDeps = {
		enabled: true,
		payments: square ? paymentsForBrowser(square) : null,
		menu: () => currentMenu(db, new Date()),
		place: input => {
			// Without Square there's no sold-out check and no deposit, so no orders.
			if (!square || !client) {
				throw new OrderError(503, 'not_set_up', "Online ordering isn't set up yet.")
			}
			return placeOrder(db, input, {
				checkSoldOut: squareSoldOutCheck(client, square.locationId),
				charge: squareCharge(client, square.locationId),
			})
		},
	}
	if ('missing' in ordering.square) {
		const missing = ordering.square.missing.join(', ')
		console.warn(`ordering is on but Square isn't set up (missing ${missing}): orders are refused`)
	}
}

const app = createApp({ subscribe, unsubscribe, ordering: orderingDeps })

serve({ fetch: app.fetch, port: env.PORT }, info => {
	const state = ordering.enabled ? 'on' : 'off'
	console.log(`farm api listening on http://localhost:${info.port}; online ordering ${state}`)
})
