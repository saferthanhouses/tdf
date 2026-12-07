import { serve } from '@hono/node-server'
import { createApp, type OrderingDeps } from './src/app.js'
import { db } from './src/db.js'
import { env } from './src/env.js'
import { loadOrderingConfig } from './src/orders/order.config.js'
import { currentMenu, OrderError, placeOrder } from './src/orders/order.service.js'
import { squareSoldOutCheck } from './src/orders/sold-out.js'
import { squareClient } from './src/square/client.js'
import { subscribe, unsubscribe } from './src/subscribers.js'

const ordering = loadOrderingConfig()
let orderingDeps: OrderingDeps | undefined
if (ordering.enabled) {
	const square = ordering.square
	const checkSoldOut =
		'missing' in square
			? undefined
			: squareSoldOutCheck(
					squareClient({ token: square.token, environment: square.environment }),
					square.locationId,
				)
	orderingDeps = {
		enabled: true,
		menu: () => currentMenu(db, new Date()),
		place: input => {
			// Without Square there's no live sold-out check, so no orders.
			if (!checkSoldOut)
				throw new OrderError(503, 'not_set_up', "Online ordering isn't set up yet.")
			return placeOrder(db, input, { checkSoldOut })
		},
	}
	if ('missing' in square)
		console.warn(
			`ordering is on but Square isn't set up (missing ${square.missing.join(', ')}): orders are refused`,
		)
}

const app = createApp({ subscribe, unsubscribe, ordering: orderingDeps })

serve({ fetch: app.fetch, port: env.PORT }, info => {
	console.log(
		`farm api listening on http://localhost:${info.port}; online ordering ${ordering.enabled ? 'on' : 'off'}`,
	)
})
