// Messages about orders, through an outbox: confirming an order queues its messages in the same
// transaction, and a delivery loop sends what's owed, retrying with backoff. A slow or failing
// provider never fails an order, and a message is never lost to a crash between "paid" and "sent".
import type { Kysely } from 'kysely'
import type { Database, OrderMessageKind } from '../database.js'
import type {
	EmailMessage,
	PushMessage,
	SendEmail,
	SendPush,
	SendResult,
} from './notification.dto.js'
import { toConfirmationEmail, toOwnerAlert, toReminderEmail } from './notification.mapper.js'
import * as repo from './notification.repository.js'
import type { OrderForMessage } from './notification.repository.js'

type Db = Kysely<Database>

const BATCH_SIZE = 20
const MAX_ATTEMPTS = 12
const FIRST_RETRY_MS = 60_000
const MAX_RETRY_MS = 6 * 60 * 60_000
export const DELIVERY_INTERVAL_MS = 60_000

// Retry after 1 minute, then 2, 4, 8… up to 6 hours: about a day and a half in all.
export const retryDelayMs = (attempts: number) =>
	Math.min(FIRST_RETRY_MS * 2 ** Math.max(attempts - 1, 0), MAX_RETRY_MS)

// What a newly confirmed order is owed. Call inside the transaction that confirms it.
export const queueOrderConfirmation = (trx: Db, orderId: string, now: Date) =>
	repo.queueMessages(trx, orderId, ['confirmation', 'owner_alert'], now)

// Where each message for these orders got to
export const messagesForOrders = (db: Db, orderIds: string[]) =>
	repo.findMessagesForOrders(db, orderIds)

type Rendered =
	{ channel: 'email'; message: EmailMessage } | { channel: 'push'; message: PushMessage }

const RENDER: Record<OrderMessageKind, (order: OrderForMessage) => Rendered> = {
	confirmation: order => ({ channel: 'email', message: toConfirmationEmail(order) }),
	reminder: order => ({ channel: 'email', message: toReminderEmail(order) }),
	owner_alert: order => ({ channel: 'push', message: toOwnerAlert(order) }),
}

export interface DeliveryDeps {
	db: Db
	// Null when the channel isn't set up: its messages are skipped, not kept waiting
	sendEmail: SendEmail | null
	sendPush: SendPush | null
	now?: () => Date
}

export interface DeliveryReport {
	reminders: number // reminders queued this round
	sent: number
	retrying: number
	failed: number
	skipped: number
}

// Why a message shouldn't be sent any more, if it shouldn't
function reasonToSkip(kind: OrderMessageKind, order: OrderForMessage | undefined, now: Date) {
	if (!order) return 'the order no longer exists'
	if (order.status !== 'confirmed') return `the order is ${order.status}`
	if (kind === 'reminder' && order.pickup_start <= now) return 'pickup has already started'
	return null
}

export function createMessageDelivery({
	db,
	sendEmail,
	sendPush,
	now = () => new Date(),
}: DeliveryDeps) {
	async function send(rendered: Rendered, idempotencyKey: string): Promise<SendResult> {
		if (rendered.channel === 'email') return sendEmail!(rendered.message, idempotencyKey)
		return sendPush!(rendered.message)
	}

	async function deliver(due: { order_id: string; kind: OrderMessageKind; attempts: number }) {
		const at = now()
		const order = await repo.findOrderForMessage(db, due.order_id)
		const skip = reasonToSkip(due.kind, order, at)
		if (skip) {
			await repo.markClosed(db, due, 'skipped', skip)
			return 'skipped' as const
		}
		const rendered = RENDER[due.kind](order!)
		if ((rendered.channel === 'email' ? sendEmail : sendPush) === null) {
			await repo.markClosed(db, due, 'skipped', `${rendered.channel} isn't set up`)
			return 'skipped' as const
		}

		const label = `${due.kind} for order ${order!.short_code}`
		let result: SendResult
		try {
			result = await send(rendered, `${due.order_id}-${due.kind}`)
		} catch (err) {
			result = { outcome: 'retry', detail: err instanceof Error ? err.message : String(err) }
		}

		if (result.outcome === 'sent') {
			await repo.markSent(db, due, result.providerId, now())
			return 'sent' as const
		}
		const attempts = due.attempts + 1
		if (result.outcome === 'rejected' || attempts >= MAX_ATTEMPTS) {
			console.error(`${label} failed after ${attempts} attempt(s): ${result.detail}`)
			await repo.markClosed(db, due, 'failed', result.detail)
			return 'failed' as const
		}
		console.warn(`${label} not sent (attempt ${attempts}), retrying: ${result.detail}`)
		await repo.markRetry(db, due, result.detail, new Date(at.getTime() + retryDelayMs(attempts)))
		return 'retrying' as const
	}

	// One round: queue reminders that are due, then send everything owed.
	async function runOnce(): Promise<DeliveryReport> {
		const report: DeliveryReport = { reminders: 0, sent: 0, retrying: 0, failed: 0, skipped: 0 }
		report.reminders = await repo.queueDueReminders(db, now())
		for (const due of await repo.findDueMessages(db, now(), BATCH_SIZE)) {
			report[await deliver(due)]++
		}
		return report
	}

	// Rounds never overlap: a kick during a round runs one more round after it.
	let running: Promise<void> | null = null
	let again = false
	function kick() {
		if (running) {
			again = true
			return
		}
		running = (async () => {
			do {
				again = false
				await runOnce().catch(err => console.error('message delivery failed:', err))
			} while (again)
			running = null
		})()
	}

	// Every minute, and whenever an order is confirmed (kick). Returns a function that stops it.
	function start(intervalMs = DELIVERY_INTERVAL_MS) {
		kick()
		const timer = setInterval(kick, intervalMs)
		return () => clearInterval(timer)
	}

	return { runOnce, kick, start, idle: () => running ?? Promise.resolve() }
}

export type MessageDelivery = ReturnType<typeof createMessageDelivery>
