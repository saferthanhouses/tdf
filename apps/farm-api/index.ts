import { serve } from '@hono/node-server'
import { createApp, type OrderingDeps } from './src/app.js'
import { db } from './src/db.js'
import { env } from './src/env.js'
import { loadNotificationConfig } from './src/notifications/notification.config.js'
import { createMessageDelivery } from './src/notifications/notification.service.js'
import { resendSender } from './src/notifications/resend.js'
import { loadOrderingConfig, paymentsForBrowser } from './src/orders/order.config.js'
import { currentMenu, OrderError, placeOrder } from './src/orders/order.service.js'
import { squareCharge } from './src/orders/payments.js'
import { squareSoldOutCheck } from './src/orders/sold-out.js'
import { squareClient } from './src/square/client.js'
import { subscribe, unsubscribe } from './src/subscribers.js'

// Emails about orders (confirmations, reminders, the owner's daily summary): sent from an outbox
// every minute, and straight after each order. Runs whether or not ordering is on, so reminders
// and retries for orders already placed still go out.
const email = loadNotificationConfig()
const emailReady = !('missing' in email)
const delivery = createMessageDelivery({
	db,
	sendEmail: emailReady ? resendSender(email) : null,
	ownerEmail: emailReady ? email.ownerEmail : null,
})
delivery.start()
if (!emailReady) {
	console.warn(`emails aren't set up (missing ${email.missing.join(', ')}): they're skipped`)
}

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
				onConfirmed: delivery.kick,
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
