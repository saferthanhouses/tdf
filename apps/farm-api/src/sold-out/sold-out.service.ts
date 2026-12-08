// Keeps the open runs' menus in step with Square's sold-out toggle on the Online orders location.
// The menu is otherwise frozen when a run opens; sold-out is the one thing that changes. Orders
// already placed are untouched (they're still owed), and placing an order checks Square live
// anyway, so the menu's flag is what the page shows, at most one sync old.
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import type { SoldOutCheck } from '../orders/sold-out.js'
import * as repo from './sold-out.repository.js'

type Db = Kysely<Database>

export const SYNC_INTERVAL_MS = 10 * 60_000
// Square's BatchRetrieveCatalogObjects takes at most 1000 IDs
const BATCH_LIMIT = 1000

export interface SyncReport {
	checked: number // variations asked about
	soldOut: string[] // "run 3: Lamb leg (LAMB_BONE_IN)", newly sold out
	back: string[] // newly available again
}

const label = (r: repo.OpenMenuRow) => `run ${r.run_id}: ${r.item_name} (${r.square_variation_id})`

export async function syncSoldOut(db: Db, check: SoldOutCheck): Promise<SyncReport> {
	const rows = await repo.findOpenMenuRows(db)
	const ids = [...new Set(rows.map(r => r.square_variation_id))]
	const soldOut = new Set<string>()
	for (let i = 0; i < ids.length; i += BATCH_LIMIT) {
		for (const id of await check(ids.slice(i, i + BATCH_LIMIT))) soldOut.add(id)
	}

	const report: SyncReport = { checked: ids.length, soldOut: [], back: [] }
	for (const row of rows) {
		const now = soldOut.has(row.square_variation_id)
		if (now === row.sold_out) continue
		await repo.setSoldOut(db, row.run_id, row.square_variation_id, now)
		;(now ? report.soldOut : report.back).push(label(row))
	}
	return report
}

// Every 10 minutes, and whenever Square says the catalog changed (kick). Rounds never overlap: a
// kick during a round (webhooks come in bursts) runs one more round after it.
export function createSoldOutSync({ db, check }: { db: Db; check: SoldOutCheck }) {
	async function runOnce() {
		const report = await syncSoldOut(db, check)
		if (report.soldOut.length) console.log(`sold out now: ${report.soldOut.join(', ')}`)
		if (report.back.length) console.log(`available again: ${report.back.join(', ')}`)
		return report
	}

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
				await runOnce().catch(err => console.error('sold-out sync failed:', err))
			} while (again)
			running = null
		})()
	}

	function start(intervalMs = SYNC_INTERVAL_MS) {
		kick()
		const timer = setInterval(kick, intervalMs)
		return () => clearInterval(timer)
	}

	return { runOnce, kick, start, idle: () => running ?? Promise.resolve() }
}

export type SoldOutSync = ReturnType<typeof createSoldOutSync>
