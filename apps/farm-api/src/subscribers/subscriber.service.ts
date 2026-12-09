// Joining and leaving the farm updates list. Unsubscribing works from any of our emails' links:
// a subscriber's own token, or the token on a farm update sent to a past customer. Either way the
// address is opted out of farm updates for good, until it signs up again.
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import { findRecipientByToken } from '../updates/update.repository.js'
import type { Signup } from './subscriber.dto.js'
import type { ImportPerson } from './subscriber.import.js'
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

export interface ImportResult {
	added: number
	alreadyListed: number // on the list already, subscribed or unsubscribed: left as they are
	optedOut: number // unsubscribed from farm updates: never added back by an import
}

// People from an old list, added as subscribers dated when they first signed up. An import never
// re-subscribes anyone: only a signup of their own does that. A dry run only counts.
export function importSubscribers(
	db: Db,
	people: ImportPerson[],
	{ dryRun }: { dryRun: boolean },
): Promise<ImportResult> {
	return db.transaction().execute(async trx => {
		const emails = people.map(p => p.email)
		const [listed, optedOut] = await Promise.all([
			repo.findSubscriberEmails(trx, emails),
			repo.findOptedOutEmails(trx, emails),
		])
		const toAdd = people.filter(p => !listed.has(p.email) && !optedOut.has(p.email))
		const added = dryRun ? toAdd.length : (await repo.insertImported(trx, toAdd)).length
		return { added, alreadyListed: listed.size, optedOut: optedOut.size }
	})
}
