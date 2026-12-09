// Adds an old email list to the farm updates list: a Squarespace profiles export (only those who
// accepted email marketing) or a Google Form's responses. Safe to re-run: anyone already on the
// list, or who unsubscribed, is left as they are. Prints counts and row numbers, never addresses.
//
//   npm run farm:subscribers:import -- --format squarespace --source squarespace --dry-run file.csv
//   (from the repo root, against the dev farm database; in production, run it in the farm-migrate
//   container with the CSV on stdin: … import-subscribers.ts --format … --source … -  < file.csv)
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { db } from '../src/db.js'
import { IMPORT_FORMATS, READERS, type ImportFormat } from '../src/subscribers/subscriber.import.js'
import { importSubscribers } from '../src/subscribers/subscriber.service.js'

const USAGE =
	'Usage: import-subscribers.ts --format squarespace|google-form --source <label> [--dry-run] <file.csv | ->'
const MAX_SOURCE = 255
const STDIN = 0

const { values, positionals } = parseArgs({
	options: {
		format: { type: 'string' },
		source: { type: 'string' },
		'dry-run': { type: 'boolean', default: false },
	},
	allowPositionals: true,
})
const format = values.format as ImportFormat | undefined
const source = values.source?.trim()
const file = positionals[0]
if (!format || !IMPORT_FORMATS.includes(format) || !source || source.length > MAX_SOURCE || !file) {
	console.error(USAGE)
	process.exit(2)
}
const dryRun = values['dry-run']

const rowList = (rows: number[]) => (rows.length ? ` (rows ${rows.join(', ')})` : '')

try {
	const text = readFileSync(file === '-' ? STDIN : file, 'utf8')
	const report = READERS[format](text, source)
	const result = await importSubscribers(db, report.people, { dryRun })
	const lines = [
		`${report.rows} rows read`,
		format === 'squarespace' && `${report.notOptedIn} skipped: didn't accept email marketing`,
		`${report.invalidRows.length} skipped: no valid email address${rowList(report.invalidRows)}`,
		`${report.duplicates} duplicates in the file (earliest signup date kept)`,
		report.badDateRows.length &&
			`${report.badDateRows.length} with no readable date, given the file's earliest${rowList(report.badDateRows)}`,
		`${report.people.length} people in the file`,
		`${result.alreadyListed} already on the list (left as they are)`,
		`${result.optedOut} unsubscribed earlier (not added back)`,
		`${result.added} ${dryRun ? 'would be added (dry run: nothing written)' : 'added'}`,
	]
	console.log(lines.filter(Boolean).join('\n'))
} catch (err) {
	console.error(`import failed: ${(err as Error).message}`)
	process.exitCode = 1
} finally {
	await db.destroy()
}
