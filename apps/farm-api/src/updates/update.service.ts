// Farm update emails: the rules. A draft can be edited, test-sent to the owner, scheduled or sent
// now. "Send now" is scheduling for now: either way the delivery loop (notifications) starts it
// when it falls due, fixing the audience at that moment, and sends one outbox email per address.
// Once scheduled it can't be edited; it can go back to a draft until it starts, and a send can be
// stopped part way.
import type { Kysely } from 'kysely'
import type { Database, UpdateAudience, UpdateStatus } from '../database.js'
import { fromNyInput } from '../time.js'
import { AUDIENCES, type Contact, type ContactFilter, type UpdateFields } from './update.dto.js'
import * as repo from './update.repository.js'

type Db = Kysely<Database>

const NO_SUCH_UPDATE = 'No such update'
const NOT_A_DRAFT = "This update has been scheduled or sent, so it can't be changed"
const NOT_SCHEDULED = "This update isn't scheduled"
const NOT_SENDING = "This update isn't scheduled or sending"
const CANT_TEST = 'Test sends are for updates that are still to go'
const BAD_TIME = 'Choose a date and time to send it'
const IN_THE_PAST = 'That time has passed. Choose a later one, or send it now.'
export const STOPPED = 'stopped from the admin'

export class UpdateError extends Error {}

const DRAFT: UpdateStatus[] = ['draft']
const NOT_YET_SENT: UpdateStatus[] = ['draft', 'scheduled']

async function requireUpdate(db: Db, id: number) {
	const update = await repo.findUpdate(db, id)
	if (!update) throw new UpdateError(NO_SUCH_UPDATE)
	return update
}

export const listUpdates = (db: Db) => repo.findUpdateSummaries(db)

export async function getUpdate(db: Db, id: number) {
	const update = await repo.findUpdate(db, id)
	if (!update) return undefined
	const [counts, failed, audienceSizes] = await Promise.all([
		repo.countRecipients(db, id),
		repo.findFailedRecipients(db, id),
		countAudiences(db),
	])
	return { update, counts, failed, audienceSizes }
}
export type UpdateDetail = NonNullable<Awaited<ReturnType<typeof getUpdate>>>

// How many people each audience reaches now
export async function countAudiences(db: Db) {
	const sizes = await Promise.all(AUDIENCES.map(a => repo.findAudienceEmails(db, a)))
	return Object.fromEntries(AUDIENCES.map((a, i) => [a, sizes[i]!.length])) as Record<
		UpdateAudience,
		number
	>
}

export async function createDraft(db: Db, fields: UpdateFields) {
	const { id } = await repo.insertUpdate(db, fields)
	return id
}

export async function saveDraft(db: Db, id: number, fields: UpdateFields, now: Date) {
	await requireUpdate(db, id)
	const saved = await repo.updateDraft(db, id, fields, now)
	if (!saved.numUpdatedRows) throw new UpdateError(NOT_A_DRAFT)
}

export async function deleteDraft(db: Db, id: number) {
	await requireUpdate(db, id)
	const deleted = await repo.deleteDraft(db, id)
	if (!deleted.numDeletedRows) throw new UpdateError(NOT_A_DRAFT)
}

// Sent to the owner by the delivery loop, within a minute, with "[Test]" on the subject
export async function sendTest(db: Db, id: number, now: Date) {
	const update = await requireUpdate(db, id)
	if (!NOT_YET_SENT.includes(update.status)) throw new UpdateError(CANT_TEST)
	await repo.insertTestRecipient(db, id, now)
}

// sendAt: a New York datetime-local value, or undefined for now
export async function schedule(db: Db, id: number, sendAtInput: string | undefined, now: Date) {
	await requireUpdate(db, id)
	let sendAt = now
	if (sendAtInput !== undefined) {
		const parsed = fromNyInput(sendAtInput)
		if (!parsed) throw new UpdateError(BAD_TIME)
		if (parsed < now) throw new UpdateError(IN_THE_PAST)
		sendAt = parsed
	}
	const set = await repo.setStatus(db, id, DRAFT, { status: 'scheduled', send_at: sendAt }, now)
	if (!set.numUpdatedRows) throw new UpdateError(NOT_A_DRAFT)
	return sendAt
}

// Scheduled, not started: back to a draft to change
export async function unschedule(db: Db, id: number, now: Date) {
	await requireUpdate(db, id)
	const set = await repo.setStatus(db, id, ['scheduled'], { status: 'draft', send_at: null }, now)
	if (!set.numUpdatedRows) throw new UpdateError(NOT_SCHEDULED)
}

// Scheduled or part sent: nothing more goes out. What's sent is sent.
export function stop(db: Db, id: number, now: Date) {
	return db.transaction().execute(async trx => {
		const update = await repo.lockUpdate(trx, id)
		if (!update) throw new UpdateError(NO_SUCH_UPDATE)
		if (update.status !== 'scheduled' && update.status !== 'sending') {
			throw new UpdateError(NOT_SENDING)
		}
		await repo.skipPendingRecipients(trx, id, STOPPED)
		await repo.setStatus(trx, id, [update.status], { status: 'cancelled', finished_at: now }, now)
	})
}

// --- The delivery loop's side

// Scheduled updates whose time has come: fix their audience and start sending. Returns how many.
export async function startDueUpdates(db: Db, now: Date) {
	let started = 0
	for (const { id } of await repo.findDueUpdateIds(db, now)) {
		await db.transaction().execute(async trx => {
			const update = await repo.lockUpdate(trx, id)
			// Stopped or sent back to a draft since it was found
			if (update?.status !== 'scheduled') return
			const emails = await repo.findAudienceEmails(trx, update.audience)
			await repo.insertRecipients(trx, id, emails, now)
			await repo.setStatus(trx, id, ['scheduled'], { status: 'sending', started_at: now }, now)
			started++
		})
	}
	return started
}

export const finishSentUpdates = (db: Db, now: Date) => repo.finishSentUpdates(db, now)

// --- The audience page

const MATCHES: Record<ContactFilter, (c: Contact) => boolean> = {
	all: c => !c.unsubscribed && (c.subscribed || c.orders > 0),
	subscribers: c => c.subscribed && !c.unsubscribed,
	customers: c => c.orders > 0 && !c.unsubscribed,
	customers_only: c => c.orders > 0 && !c.subscribed && !c.unsubscribed,
	unsubscribed: c => c.unsubscribed,
}

export async function listContacts(db: Db, filter: ContactFilter) {
	const contacts: Contact[] = (await repo.findContacts(db)).map(r => ({
		email: r.email,
		subscribed: r.subscribed,
		source: r.source,
		subscribedAt: r.subscribed_at,
		unsubscribed: r.unsubscribed,
		orders: r.orders,
		lastOrderAt: r.last_order_at,
	}))
	const counts = Object.fromEntries(
		Object.entries(MATCHES).map(([f, match]) => [f, contacts.filter(match).length]),
	) as Record<ContactFilter, number>
	return { contacts: contacts.filter(MATCHES[filter]), counts }
}
