// A throwaway, fully migrated farm database for *.dbtest.ts files. Uses the dev Postgres from
// .env.dev (npm run farm:test:db from the repo root loads it).
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { after, before } from 'node:test'
import type { Kysely } from 'kysely'
import { FileMigrationProvider, Migrator } from 'kysely/migration'
import pg from 'pg'
import { createDb, type Database } from '../database.js'

const connection = () => ({
	host: process.env.DB_HOST ?? 'localhost',
	port: Number(process.env.DB_PORT ?? 5432),
	user: process.env.DB_USER,
	password: process.env.DB_PASSWORD,
})

// Registers before/after hooks and returns a getter for the database they create.
export function useTestDatabase(): () => Kysely<Database> {
	const name = `farm_test_${process.pid}_${Math.floor(Math.random() * 1e6)}`
	let db: Kysely<Database> | undefined

	async function admin(statement: string) {
		const client = new pg.Client({ ...connection(), database: 'postgres' })
		await client.connect()
		try {
			await client.query(statement)
		} finally {
			await client.end()
		}
	}

	before(async () => {
		await admin(`CREATE DATABASE ${name}`)
		db = createDb({ ...connection(), database: name })
		const migrator = new Migrator({
			db,
			provider: new FileMigrationProvider({
				fs,
				path,
				migrationFolder: path.join(import.meta.dirname, '..', '..', 'migrations'),
			}),
		})
		const { error } = await migrator.migrateToLatest()
		if (error) throw error
	})

	after(async () => {
		await db?.destroy()
		await admin(`DROP DATABASE IF EXISTS ${name}`)
	})

	return () => {
		if (!db) throw new Error('The test database is only available inside tests')
		return db
	}
}
