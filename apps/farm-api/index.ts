import { serve } from '@hono/node-server'
import { createApp, type ContactDeps, type OrderingDeps } from './src/app.js'
import { sendContactMessage } from './src/contact/contact.service.js'
import { db } from './src/db.js'
import { env } from './src/env.js'
import { loadNotificationConfig } from './src/notifications/notification.config.js'
import { createMessageDelivery } from './src/notifications/notification.service.js'
import { resendSender } from './src/notifications/resend.js'
import { loadOrderingConfig, paymentsForBrowser } from './src/orders/order.config.js'
import { currentMenu, OrderError, placeOrder } from './src/orders/order.service.js'
import { squareCharge } from './src/orders/payments.js'
import { squareSoldOutCheck } from './src/orders/sold-out.js'
import { createRunCloser } from './src/runs/run.service.js'
import type { WebhookDeps } from './src/sold-out/sold-out.controller.js'
import { loadWebhookConfig } from './src/sold-out/sold-out.config.js'
import { createSoldOutSync } from './src/sold-out/sold-out.service.js'
import { squareClient } from './src/square/client.js'
import type { Signup } from './src/subscribers/subscriber.dto.js'
import { subscribe, unsubscribe } from './src/subscribers/subscriber.service.js'
import { loadUpdateConfig } from './src/updates/update.config.js'

// Emails about orders (confirmations, reminders, the owner's daily summary): sent from an outbox
// every minute, and straight after each order. Runs whether or not ordering is on, so reminders
// and retries for orders already placed still go out.
const email = loadNotificationConfig()
const emailReady = !('missing' in email)
const sendEmail = emailReady ? resendSender(email) : null
const ownerEmail = emailReady ? email.ownerEmail : null
// Farm updates (written in the admin) go out through the same outbox
const updates = loadUpdateConfig()
const siteUrl = 'missing' in updates ? null : updates.siteUrl
const delivery = createMessageDelivery({ db, sendEmail, ownerEmail, siteUrl })
delivery.start()
if (!emailReady) {
	console.warn(`emails aren't set up (missing ${email.missing.join(', ')}): they're skipped`)
}
if (!siteUrl) console.warn("SITE_URL isn't set: farm updates wait, scheduled, until it is")

// Runs close at their deadline (checked every minute), queuing the owner's pick list
createRunCloser({ db, onClosed: delivery.kick }).start()

const ordering = loadOrderingConfig()
let orderingDeps: OrderingDeps | undefined
let squareWebhook: WebhookDeps | undefined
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

	// Sold-out on /order follows Square: every 10 minutes, and straight away on Square's webhook
	if (square && client) {
		const soldOut = createSoldOutSync({
			db,
			check: squareSoldOutCheck(client, square.locationId),
		})
		soldOut.start()
		const webhook = loadWebhookConfig()
		if (webhook && !('missing' in webhook)) {
			squareWebhook = { ...webhook, onCatalogChange: soldOut.kick }
		} else {
			const missing = webhook ? ` (missing ${webhook.missing.join(', ')})` : ''
			console.warn(`Square's webhook isn't set up${missing}: sold-out syncs every 10 minutes`)
		}
	}
}

// The site's contact form: emailed to the owner straight away, replies going to the visitor
const contact: ContactDeps = {
	send: message => sendContactMessage(message, { sendEmail, ownerEmail }),
}

const app = createApp({
	subscribe: (signup: Signup) => subscribe(db, signup),
	unsubscribe: token => unsubscribe(db, token),
	ordering: orderingDeps,
	squareWebhook,
	contact,
})

serve({ fetch: app.fetch, port: env.PORT }, info => {
	const state = ordering.enabled ? 'on' : 'off'
	console.log(`farm api listening on http://localhost:${info.port}; online ordering ${state}`)
})
