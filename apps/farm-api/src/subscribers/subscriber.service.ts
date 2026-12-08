// Joining and leaving the farm updates list. Unsubscribing works from any of our emails' links:
// a subscriber's own token, or the token on a farm update sent to a past customer. Either way the
// address is opted out of farm updates for good, until it signs up again.
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import { findRecipientByToken } from '../updates/update.repository.js'
import type { Signup } from './subscriber.dto.js'
import * as repo from './subscriber.repository.js'

type Db = Kysely<Database>

// Signing up is asking for updates: it clears any earlier opt-out.
export function subscribe(db: Db, signup: Signup): Promise<void> {
	return db.transaction().execute(async trx => {
		await repo.upsertSubscriber(trx, signup)
		await repo.deleteOptOut(trx, signup.email)
	})
}

// False if no email of ours has this token.
export function unsubscribe(db: Db, token: string): Promise<boolean> {
	return db.transaction().execute(async trx => {
		const subscriber = await repo.unsubscribeByToken(trx, token)
		if (subscriber) {
			await repo.insertOptOut(trx, subscriber.email)
			return true
		}
		const recipient = await findRecipientByToken(trx, token)
		if (!recipient) return false
		// A test send to the owner: nobody to take off the list
		if (recipient.email === null) return true
		await repo.insertOptOut(trx, recipient.email)
		await repo.unsubscribeByEmail(trx, recipient.email)
		return true
	})
}
