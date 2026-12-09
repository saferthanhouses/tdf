// Importing an old list against a real (throwaway) database.
import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { findSubscribersBetween } from '../notifications/notification.repository.js'
import { useTestDatabase } from '../testing/database.js'
import type { ImportPerson } from './subscriber.import.js'
import * as repo from './subscriber.repository.js'
import { importSubscribers, subscribe } from './subscriber.service.js'

const db = useTestDatabase()
const longAgo = new Date('2025-04-17T16:10:46Z')
const person = (email: string, signedUpAt = longAgo): ImportPerson => ({
	email,
	signedUpAt,
	source: 'squarespace',
})

beforeEach(async () => {
	await db().deleteFrom('email_opt_outs').execute()
	await db().deleteFrom('subscriber').execute()
})

const subscribers = () =>
	db()
		.selectFrom('subscriber')
		.select(['email', 'source', 'created_at', 'unsubscribed_at'])
		.orderBy('email')
		.execute()

test('adds people dated when they first signed up, with where they came from', async () => {
	const result = await importSubscribers(db(), [person('a@example.com'), person('b@example.com')], {
		dryRun: false,
	})
	assert.deepEqual(result, { added: 2, alreadyListed: 0, optedOut: 0 })
	assert.deepEqual(await subscribers(), [
		{ email: 'a@example.com', source: 'squarespace', created_at: longAgo, unsubscribed_at: null },
		{ email: 'b@example.com', source: 'squarespace', created_at: longAgo, unsubscribed_at: null },
	])
})

test("an import doesn't make anyone a new subscriber in today's summary", async () => {
	const before = new Date()
	await importSubscribers(db(), [person('a@example.com')], { dryRun: false })
	const today = await findSubscribersBetween(
		db(),
		new Date(before.getTime() - 60_000),
		new Date(Date.now() + 60_000),
	)
	assert.deepEqual(today, [])
})

test('people already on the list, or who unsubscribed, are left as they are', async () => {
	await subscribe(db(), { email: 'here@example.com', source: '/markets' })
	await subscribe(db(), { email: 'gone@example.com', source: '/' })
	await repo.unsubscribeByEmail(db(), 'gone@example.com')
	await repo.insertOptOut(db(), 'gone@example.com')
	await repo.insertOptOut(db(), 'customer@example.com') // a past customer who unsubscribed

	const result = await importSubscribers(
		db(),
		[
			person('here@example.com'),
			person('gone@example.com'),
			person('customer@example.com'),
			person('new@example.com'),
		],
		{ dryRun: false },
	)
	assert.deepEqual(result, { added: 1, alreadyListed: 2, optedOut: 2 })
	const rows = await subscribers()
	assert.deepEqual(
		rows.map(r => [r.email, r.source, r.unsubscribed_at !== null]),
		[
			['gone@example.com', '/', true],
			['here@example.com', '/markets', false],
			['new@example.com', 'squarespace', false],
		],
	)
})

test('running it twice adds nobody the second time', async () => {
	const people = [person('a@example.com'), person('b@example.com')]
	await importSubscribers(db(), people, { dryRun: false })
	const again = await importSubscribers(db(), people, { dryRun: false })
	assert.deepEqual(again, { added: 0, alreadyListed: 2, optedOut: 0 })
	assert.equal((await subscribers()).length, 2)
})

test('a dry run counts but writes nothing', async () => {
	const result = await importSubscribers(db(), [person('a@example.com')], { dryRun: true })
	assert.deepEqual(result, { added: 1, alreadyListed: 0, optedOut: 0 })
	assert.deepEqual(await subscribers(), [])
})
