// Every query for farm update emails: the audiences, the drafts, and their recipients in the
// outbox. Functions take the db or a transaction, so the service decides what runs together.
import { sql, type Kysely, type RawBuilder } from 'kysely'
import type { Database, OrderStatus, UpdateAudience, UpdateStatus } from '../database.js'
import type { UpdateFields } from './update.dto.js'

type Db = Kysely<Database>

// Orders whose deposit was paid: these people are customers. (Pending and failed never were.)
const PAID: OrderStatus[] = ['confirmed', 'fulfilled', 'no_show', 'cancelled']

// --- Audiences

// Unsubscribed from farm updates: an opt-out, or a subscriber row marked unsubscribed (from before
// opt-outs were kept)
function notOptedOut(email: RawBuilder<unknown>) {
	return sql<boolean>`not exists (select 1 from email_opt_outs x where x.email = ${email})
		and not exists (
			select 1 from subscriber u where u.email = ${email} and u.unsubscribed_at is not null
		)`
}

const subscriberEmails = sql`select email from subscriber where unsubscribed_at is null`
const customerEmails = sql`select distinct lower(btrim(email)) as email from orders
	where status in (${sql.join(PAID)})`

const AUDIENCE_SQL: Record<UpdateAudience, RawBuilder<unknown>> = {
	subscribers: subscriberEmails,
	customers: customerEmails,
	everyone: sql`${subscriberEmails} union ${customerEmails}`,
}

// Who an update to this audience would go to now, in address order
export async function findAudienceEmails(db: Db, audience: UpdateAudience) {
	const { rows } = await sql<{ email: string }>`
		select a.email from (${AUDIENCE_SQL[audience]}) a
		where ${notOptedOut(sql.ref('a.email'))}
		order by a.email`.execute(db)
	return rows.map(r => r.email)
}

// Every address we have, with what we know about it, newest first
export async function findContacts(db: Db) {
	const { rows } = await sql<{
		email: string
		source: string | null
		subscribed_at: Date | null
		subscribed: boolean
		unsubscribed: boolean
		orders: number
		last_order_at: Date | null
	}>`
		with customers as (
			select lower(btrim(email)) as email, count(*)::int as orders, max(created_at) as last_order_at
			from orders where status in (${sql.join(PAID)})
			group by 1
		),
		emails as (
			select email from subscriber
			union select email from customers
			union select email from email_opt_outs
		)
		select e.email, s.source, s.created_at as subscribed_at,
			(s.id is not null and s.unsubscribed_at is null) as subscribed,
			not (${notOptedOut(sql.ref('e.email'))}) as unsubscribed,
			coalesce(c.orders, 0) as orders, c.last_order_at
		from emails e
		left join subscriber s on s.email = e.email
		left join customers c on c.email = e.email
		order by greatest(s.created_at, c.last_order_at) desc nulls last, e.email`.execute(db)
	return rows
}

// --- Updates

export const insertUpdate = (db: Db, fields: UpdateFields) =>
	db.insertInto('farm_updates').values(fields).returning('id').executeTakeFirstOrThrow()

// Only a draft can change: what's scheduled or sent is what people get.
export const updateDraft = (db: Db, id: number, fields: UpdateFields, now: Date) =>
	db
		.updateTable('farm_updates')
		.set({ ...fields, updated_at: now })
		.where('id', '=', id)
		.where('status', '=', 'draft')
		.executeTakeFirst()

export const findUpdate = (db: Db, id: number) =>
	db.selectFrom('farm_updates').selectAll().where('id', '=', id).executeTakeFirst()

// Locks the update's row until the transaction ends, so a send and a cancel can't cross
export const lockUpdate = (db: Db, id: number) =>
	db.selectFrom('farm_updates').selectAll().where('id', '=', id).forUpdate().executeTakeFirst()

export function setStatus(
	db: Db,
	id: number,
	from: UpdateStatus[],
	set: { status: UpdateStatus; send_at?: Date | null; started_at?: Date; finished_at?: Date },
	now: Date,
) {
	return db
		.updateTable('farm_updates')
		.set({ ...set, updated_at: now })
		.where('id', '=', id)
		.where('status', 'in', from)
		.executeTakeFirst()
}

export const deleteDraft = (db: Db, id: number) =>
	db
		.deleteFrom('farm_updates')
		.where('id', '=', id)
		.where('status', '=', 'draft')
		.executeTakeFirst()

// Newest first, with how many of each update's emails (not tests) are sent, waiting or failed
export function findUpdateSummaries(db: Db) {
	const count = (status: string) =>
		sql<number>`count(r.id) filter (where r.status = ${status} and r.email is not null)::int`
	return db
		.selectFrom('farm_updates as u')
		.leftJoin('update_recipients as r', 'r.update_id', 'u.id')
		.select([
			'u.id',
			'u.subject',
			'u.audience',
			'u.status',
			'u.send_at',
			'u.finished_at',
			count('sent').as('sent'),
			count('pending').as('pending'),
			count('failed').as('failed'),
		])
		.groupBy('u.id')
		.orderBy('u.created_at', 'desc')
		.orderBy('u.id', 'desc')
		.execute()
}

// The update's emails (not tests) by delivery status
export async function countRecipients(db: Db, updateId: number) {
	const rows = await db
		.selectFrom('update_recipients')
		.select(['status', sql<number>`count(*)::int`.as('n')])
		.where('update_id', '=', updateId)
		.where('email', 'is not', null)
		.groupBy('status')
		.execute()
	return Object.fromEntries(rows.map(r => [r.status, r.n])) as Partial<Record<string, number>>
}

// The addresses that couldn't be sent to, and why
export const findFailedRecipients = (db: Db, updateId: number) =>
	db
		.selectFrom('update_recipients')
		.select(['email', 'last_error'])
		.where('update_id', '=', updateId)
		.where('email', 'is not', null)
		.where('status', '=', 'failed')
		.orderBy('email')
		.execute()

// --- Sending

// Scheduled updates whose time has come
export const findDueUpdateIds = (db: Db, now: Date) =>
	db
		.selectFrom('farm_updates')
		.select('id')
		.where('status', '=', 'scheduled')
		.where('send_at', '<=', now)
		.orderBy('send_at')
		.execute()

// One outbox row per address. A repeat adds nobody twice.
export async function insertRecipients(db: Db, updateId: number, emails: string[], now: Date) {
	if (!emails.length) return
	await db
		.insertInto('update_recipients')
		.values(emails.map(email => ({ update_id: updateId, email, next_attempt_at: now })))
		.onConflict(oc => oc.columns(['update_id', 'email']).doNothing())
		.execute()
}

// A test send to the owner (no address: it's resolved when it's sent)
export const insertTestRecipient = (db: Db, updateId: number, now: Date) =>
	db
		.insertInto('update_recipients')
		.values({ update_id: updateId, email: null, next_attempt_at: now })
		.execute()

// Emails owed, with what to put in them
export const findDueRecipients = (db: Db, now: Date, limit: number) =>
	db
		.selectFrom('update_recipients as r')
		.innerJoin('farm_updates as u', 'u.id', 'r.update_id')
		.select([
			'r.id',
			'r.update_id',
			'r.email',
			'r.unsubscribe_token',
			'r.attempts',
			'u.subject',
			'u.heading',
			'u.body',
			'u.image_url',
			'u.button_text',
			'u.button_url',
		])
		.where('r.status', '=', 'pending')
		.where('r.next_attempt_at', '<=', now)
		.orderBy('r.id')
		.limit(limit)
		.execute()
export type DueRecipient = Awaited<ReturnType<typeof findDueRecipients>>[number]

// Stop an update part way: the emails not yet sent are skipped
export const skipPendingRecipients = (db: Db, updateId: number, reason: string) =>
	db
		.updateTable('update_recipients')
		.set({ status: 'skipped', last_error: reason })
		.where('update_id', '=', updateId)
		.where('email', 'is not', null)
		.where('status', '=', 'pending')
		.execute()

// Sending updates with nothing left to send are sent
export const finishSentUpdates = (db: Db, now: Date) =>
	db
		.updateTable('farm_updates as u')
		.set({ status: 'sent', finished_at: now, updated_at: now })
		.where('u.status', '=', 'sending')
		.where(eb =>
			eb.not(
				eb.exists(
					eb
						.selectFrom('update_recipients as r')
						.select('r.id')
						.whereRef('r.update_id', '=', 'u.id')
						.where('r.email', 'is not', null)
						.where('r.status', '=', 'pending'),
				),
			),
		)
		.execute()

export async function isOptedOut(db: Db, email: string) {
	const { rows } = await sql<{ out: boolean }>`
		select not (${notOptedOut(sql.val(email))}) as out`.execute(db)
	return rows[0]?.out ?? false
}

// --- Unsubscribing

// The address an update's unsubscribe link is for. Undefined: no such link; email null: a test.
export const findRecipientByToken = (db: Db, token: string) =>
	db
		.selectFrom('update_recipients')
		.select('email')
		.where('unsubscribe_token', '=', token)
		.executeTakeFirst()
