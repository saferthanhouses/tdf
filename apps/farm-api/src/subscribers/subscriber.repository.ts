// Every query for the farm updates list: subscribers and opt-outs. Functions take the db or a
// transaction, so the service decides what runs together.
import { sql, type Kysely } from 'kysely'
import type { Database } from '../database.js'
import type { Signup } from './subscriber.dto.js'

type Db = Kysely<Database>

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
