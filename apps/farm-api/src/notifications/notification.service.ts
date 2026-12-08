// Emails about orders, through an outbox. Confirming an order queues the customer's confirmation in
// the same transaction, and closing a run queues the owner's pick list the same way; reminders and
// the owner's daily summary are queued when they fall due, and farm updates (src/updates) when
// their scheduled time comes. A
// delivery loop sends what's owed, retrying with backoff. A slow or failing provider never fails an
// order, and an email is never lost to a crash between "paid" and "sent".
import type { Kysely } from 'kysely'
import type { Database, OrderMessageKind, RunMessageKind } from '../database.js'
import { toPickList } from '../orders/order.mapper.js'
import * as orders from '../orders/order.repository.js'
import { fromNyInput, nyDate, shiftDay } from '../time.js'
import type { EmailMessage, SendEmail, SendResult } from './notification.dto.js'
import {
	toConfirmationEmail,
	toDailySummaryEmail,
	toNoOpenRunEmail,
	toPickListEmail,
	toReminderEmail,
} from './notification.mapper.js'
import * as repo from './notification.repository.js'
import { toUpdateEmail } from '../updates/update.mapper.js'
import { findDueRecipients, isOptedOut, type DueRecipient } from '../updates/update.repository.js'
import { finishSentUpdates, startDueUpdates } from '../updates/update.service.js'
import type { DeliveryTarget, OrderForMessage } from './notification.repository.js'

type Db = Kysely<Database>

const BATCH_SIZE = 20
const MAX_ATTEMPTS = 12
const FIRST_RETRY_MS = 60_000
const MAX_RETRY_MS = 6 * 60 * 60_000
export const DELIVERY_INTERVAL_MS = 60_000
// The daily summary covers the 24 hours to this time, New York, and is sent then.
const SUMMARY_TIME = '21:00'
const NO_ACTIVITY = 'no orders, payment attempts or new subscribers that day'
const EMAIL_NOT_SET_UP = "email isn't set up"
const NO_SUCH_RUN = 'the run no longer exists'
const RUN_OPEN_AGAIN = 'a run is taking orders again'
// Farm updates go out in steps of this many a round (a round is a minute), spaced to stay under
// Resend's rate limit (a few requests a second): about 50 a minute, 3,000 an hour.
const UPDATE_BATCH_SIZE = 50
const UPDATE_SEND_GAP_MS = 600
const UNSUBSCRIBED = 'unsubscribed before it was sent'
const NO_SITE_URL = "SITE_URL isn't set, so there's no unsubscribe link"

// Retry after 1 minute, then 2, 4, 8… up to 6 hours: about a day and a half in all.
export const retryDelayMs = (attempts: number) =>
	Math.min(FIRST_RETRY_MS * 2 ** Math.max(attempts - 1, 0), MAX_RETRY_MS)

// What a newly confirmed order is owed. Call inside the transaction that confirms it.
export const queueOrderConfirmation = (trx: Db, orderId: string, now: Date) =>
	repo.queueMessages(trx, orderId, ['confirmation'], now)

// What a run's closing owes the owner. Call inside the transaction that closes it.
export const queueRunMessages = (trx: Db, runId: number, kinds: RunMessageKind[], now: Date) =>
	repo.queueRunMessages(trx, runId, kinds, now)

// The run's pick list, from the orders feature's queries and mapper (not its service, which
// imports this one)
export async function loadPickList(db: Db, runId: number) {
	const run = (await orders.findRunById(db, runId))!
	const [stops, placed] = await Promise.all([
		orders.findStops(db, runId),
		orders.findRunOrders(db, runId),
	])
	const ids = placed.map(o => o.id)
	return toPickList(run, stops, placed, await orders.findLinesForOrders(db, runId, ids))
}

// Where each email for these orders got to
export const messagesForOrders = (db: Db, orderIds: string[]) =>
	repo.findMessagesForOrders(db, orderIds)

// The 24 hours a day's summary covers: 9pm the evening before to 9pm that day, New York time
export function summaryWindow(day: string) {
	return {
		from: fromNyInput(`${shiftDay(day, -1)}T${SUMMARY_TIME}`)!,
		until: fromNyInput(`${day}T${SUMMARY_TIME}`)!,
	}
}

const RENDER: Record<OrderMessageKind, (order: OrderForMessage) => EmailMessage> = {
	confirmation: toConfirmationEmail,
	reminder: toReminderEmail,
}

export interface DeliveryDeps {
	db: Db
	// Null when email isn't set up: emails are skipped, not kept waiting
	sendEmail: SendEmail | null
	ownerEmail: string | null // where the daily summary, pick lists and test farm updates go
	// The farm website, for farm updates' unsubscribe links. Null: updates wait, scheduled.
	siteUrl?: string | null
	// Between farm update emails; tests pass one that doesn't wait
	pause?: (ms: number) => Promise<void>
	now?: () => Date
}

type Outcome = 'sent' | 'retrying' | 'failed' | 'skipped'

export interface DeliveryReport {
	reminders: number // reminders queued this round
	summaries: number // daily summaries queued this round
	updates: number // farm updates started this round
	sent: number
	retrying: number
	failed: number
	skipped: number
}

// Why a customer email shouldn't be sent any more, if it shouldn't
function reasonToSkip(kind: OrderMessageKind, order: OrderForMessage | undefined, now: Date) {
	if (!order) return 'the order no longer exists'
	if (order.status !== 'confirmed') return `the order is ${order.status}`
	if (kind === 'reminder' && order.pickup_start <= now) return 'pickup has already started'
	return null
}

export function createMessageDelivery({
	db,
	sendEmail,
	ownerEmail,
	now = () => new Date(),
	siteUrl = null,
	pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
}: DeliveryDeps) {
	// Sends one email and records the outcome: sent, retry later, or give up.
	async function send(
		target: DeliveryTarget,
		attempts: number,
		label: string,
		render: () => EmailMessage | Promise<EmailMessage>,
		idempotencyKey: string,
	): Promise<Outcome> {
		if (!sendEmail) {
			await repo.markClosed(db, target, 'skipped', EMAIL_NOT_SET_UP)
			return 'skipped'
		}
		const at = now()
		let result: SendResult
		try {
			result = await sendEmail(await render(), idempotencyKey)
		} catch (err) {
			result = { outcome: 'retry', detail: err instanceof Error ? err.message : String(err) }
		}

		if (result.outcome === 'sent') {
			await repo.markSent(db, target, result.providerId, now())
			return 'sent'
		}
		const tries = attempts + 1
		if (result.outcome === 'rejected' || tries >= MAX_ATTEMPTS) {
			console.error(`${label} failed after ${tries} attempt(s): ${result.detail}`)
			await repo.markClosed(db, target, 'failed', result.detail)
			return 'failed'
		}
		console.warn(`${label} not sent (attempt ${tries}), retrying: ${result.detail}`)
		await repo.markRetry(db, target, result.detail, new Date(at.getTime() + retryDelayMs(tries)))
		return 'retrying'
	}

	async function deliverOrderEmail(due: {
		order_id: string
		kind: OrderMessageKind
		attempts: number
	}) {
		const target: DeliveryTarget = { table: 'order_messages', ...due }
		const order = await repo.findOrderForMessage(db, due.order_id)
		const skip = reasonToSkip(due.kind, order, now())
		if (skip) {
			await repo.markClosed(db, target, 'skipped', skip)
			return 'skipped'
		}
		const label = `${due.kind} for order ${order!.short_code}`
		return send(
			target,
			due.attempts,
			label,
			() => RENDER[due.kind](order!),
			`${due.order_id}-${due.kind}`,
		)
	}

	async function deliverSummary(due: { day: string; attempts: number }) {
		const target: DeliveryTarget = { table: 'daily_summaries', day: due.day }
		if (!ownerEmail) {
			await repo.markClosed(db, target, 'skipped', EMAIL_NOT_SET_UP)
			return 'skipped'
		}
		const render = async () => {
			const { from, until } = summaryWindow(due.day)
			const placed = await repo.findOrdersPlacedBetween(db, from, until)
			const runIds = [...new Set(placed.map(o => o.run_id))]
			const confirmedIds = placed.filter(o => o.status === 'confirmed').map(o => o.id)
			const [lines, totals, subscribers, listSize] = await Promise.all([
				repo.findLinesOf(db, confirmedIds),
				repo.findRunTotals(db, runIds, until),
				repo.findSubscribersBetween(db, from, until),
				repo.countSubscribersAt(db, until),
			])
			return toDailySummaryEmail({
				to: ownerEmail,
				until,
				placed,
				lines,
				totals,
				subscribers,
				listSize,
			})
		}
		return send(target, due.attempts, `summary for ${due.day}`, render, `summary-${due.day}`)
	}

	// One farm update email: to its address, or to the owner for a test send
	async function deliverUpdate(due: DueRecipient) {
		const target: DeliveryTarget = { table: 'update_recipients', id: due.id }
		const test = due.email === null
		const to = due.email ?? ownerEmail
		let skip: string | null = null
		if (!siteUrl) skip = NO_SITE_URL
		else if (!to) skip = EMAIL_NOT_SET_UP
		else if (!test && (await isOptedOut(db, to))) skip = UNSUBSCRIBED
		if (skip) {
			await repo.markClosed(db, target, 'skipped', skip)
			return 'skipped'
		}
		const render = () =>
			toUpdateEmail(due, { email: to!, token: due.unsubscribe_token, test }, siteUrl!)
		const label = `${test ? 'test of ' : ''}farm update ${due.update_id}`
		return send(target, due.attempts, label, render, `update-${due.update_id}-${due.id}`)
	}

	async function deliverRunMessage(due: {
		run_id: number
		kind: RunMessageKind
		attempts: number
	}) {
		const target: DeliveryTarget = { table: 'run_messages', run_id: due.run_id, kind: due.kind }
		const run = await repo.findRunForMessage(db, due.run_id)
		// The warning is moot once a run is taking orders again
		const moot = due.kind === 'no_open_run' && (await repo.hasOpenRun(db, now()))
		const skip = !ownerEmail ? EMAIL_NOT_SET_UP : !run ? NO_SUCH_RUN : moot ? RUN_OPEN_AGAIN : null
		if (skip) {
			await repo.markClosed(db, target, 'skipped', skip)
			return 'skipped'
		}
		const render = async () => {
			if (due.kind === 'no_open_run') return toNoOpenRunEmail(run!, ownerEmail!)
			return toPickListEmail(await loadPickList(db, due.run_id), ownerEmail!)
		}
		const label = `${due.kind} for run ${due.run_id}`
		return send(target, due.attempts, label, render, `run-${due.run_id}-${due.kind}`)
	}

	// Yesterday's and today's summaries, once their 9pm has passed: pending if anything happened
	// (orders, payment attempts or new farm updates subscribers),
	// otherwise recorded as skipped so the day isn't checked again. (Yesterday too, in case the
	// server was down at 9pm.)
	async function queueDueSummaries() {
		let queued = 0
		const at = now()
		const today = nyDate(at)
		for (const day of [shiftDay(today, -1), today]) {
			const { from, until } = summaryWindow(day)
			if (at < until || (await repo.findSummary(db, day))) continue
			const [placed, subscribers] = await Promise.all([
				repo.findOrdersPlacedBetween(db, from, until),
				repo.findSubscribersBetween(db, from, until),
			])
			const active = placed.length > 0 || subscribers.length > 0
			await repo.insertSummary(db, day, at, active ? null : NO_ACTIVITY)
			if (active) queued++
		}
		return queued
	}

	// One round: queue what's fallen due, then send everything owed.
	async function runOnce(): Promise<DeliveryReport> {
		const report: DeliveryReport = {
			reminders: await repo.queueDueReminders(db, now()),
			summaries: await queueDueSummaries(),
			// Without the site's address there'd be no unsubscribe link: they wait, scheduled
			updates: siteUrl ? await startDueUpdates(db, now()) : 0,
			sent: 0,
			retrying: 0,
			failed: 0,
			skipped: 0,
		}
		for (const due of await repo.findDueMessages(db, now(), BATCH_SIZE)) {
			report[await deliverOrderEmail(due)]++
		}
		for (const due of await repo.findDueSummaries(db, now(), BATCH_SIZE)) {
			report[await deliverSummary(due)]++
		}
		for (const due of await repo.findDueRunMessages(db, now(), BATCH_SIZE)) {
			report[await deliverRunMessage(due)]++
		}
		// Last, being the slowest: the owner's and customers' emails above don't wait behind them
		for (const due of await findDueRecipients(db, now(), UPDATE_BATCH_SIZE)) {
			const outcome = await deliverUpdate(due)
			report[outcome]++
			if (outcome !== 'skipped') await pause(UPDATE_SEND_GAP_MS)
		}
		await finishSentUpdates(db, now())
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
				await runOnce().catch(err => console.error('email delivery failed:', err))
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
