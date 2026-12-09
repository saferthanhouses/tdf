// Every query for the farm updates list: subscribers and opt-outs. Functions take the db or a
// transaction, so the service decides what runs together.
import { sql, type Insertable, type Kysely } from 'kysely'
import type { Database, SubscriberTable } from '../database.js'
import type { Signup } from './subscriber.dto.js'
import type { ImportPerson } from './subscriber.import.js'

type Db = Kysely<Database>

// Of these addresses, the ones on the list already (subscribed or not)
export async function findSubscriberEmails(db: Db, emails: string[]) {
	if (!emails.length) return new Set<string>()
	const rows = await db
		.selectFrom('subscriber')
		.select('email')
		.where('email', 'in', emails)
		.execute()
	return new Set(rows.map(r => r.email))
}

// Of these addresses, the ones that unsubscribed from farm updates
export async function findOptedOutEmails(db: Db, emails: string[]) {
	if (!emails.length) return new Set<string>()
	const rows = await db
		.selectFrom('email_opt_outs')
		.select('email')
		.where('email', 'in', emails)
		.execute()
	return new Set(rows.map(r => r.email))
}

// Imported signups, dated when they first signed up rather than now. Anyone already on the list is
// left as they are. Returns the addresses added.
export async function insertImported(db: Db, people: ImportPerson[]) {
	if (!people.length) return []
	// created_at is the database's own on signup; an import sets it to the original date
	const values = people.map(
		p =>
			({
				email: p.email,
				source: p.source,
				created_at: p.signedUpAt,
			}) as unknown as Insertable<SubscriberTable>,
	)
	const rows = await db
		.insertInto('subscriber')
		.values(values)
		.onConflict(oc => oc.column('email').doNothing())
		.returning('email')
		.execute()
	return rows.map(r => r.email)
}

// Adds the address, or re-subscribes it if it had unsubscribed. Keeps the original signup date.
export const upsertSubscriber = (db: Db, { email, source }: Signup) =>
	db
		.insertInto('subscriber')
		.values({ email, source: source ?? null })
		.onConflict(oc => oc.column('email').doUpdateSet({ unsubscribed_at: null }))
		.execute()

// Unsubscribing twice keeps the first date. Returns the address, if the token is a subscriber's.
export const unsubscribeByToken = (db: Db, token: string) =>
	db
		.updateTable('subscriber')
		.set({ unsubscribed_at: sql<Date>`coalesce(unsubscribed_at, now())` })
		.where('unsubscribe_token', '=', token)
		.returning('email')
		.executeTakeFirst()

export const unsubscribeByEmail = (db: Db, email: string) =>
	db
		.updateTable('subscriber')
		.set({ unsubscribed_at: sql<Date>`coalesce(unsubscribed_at, now())` })
		.where('email', '=', email)
		.execute()

export const insertOptOut = (db: Db, email: string) =>
	db
		.insertInto('email_opt_outs')
		.values({ email: email.trim().toLowerCase() })
		.onConflict(oc => oc.column('email').doNothing())
		.execute()

export const deleteOptOut = (db: Db, email: string) =>
	db.deleteFrom('email_opt_outs').where('email', '=', email).execute()
