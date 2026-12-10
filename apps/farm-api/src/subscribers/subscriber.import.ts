// Email lists from before this site, as farm updates subscribers: a Squarespace profiles export and
// a Google Form's responses. Pure functions: parse the CSV, keep the people who asked for email,
// normalise their addresses and signup dates, and merge lists. Writing is the service's job
// (importSubscribers in subscriber.service.ts); scripts/import-subscribers.ts runs it.
import { fromNyInput } from '../time.js'
import { signup } from './subscriber.dto.js'

export const IMPORT_FORMATS = ['squarespace', 'google-form'] as const
export type ImportFormat = (typeof IMPORT_FORMATS)[number]

// Someone to add, with when they first signed up
export interface ImportPerson {
	email: string
	signedUpAt: Date
	source: string
}

// What became of a file's rows. Row numbers are the spreadsheet's (the header is row 1), so a
// problem can be found without printing anyone's address.
export interface ImportReport {
	rows: number
	notOptedIn: number // Squarespace profiles that didn't accept email marketing
	invalidRows: number[] // no address, or not an email address
	badDateRows: number[] // an unreadable date: given the file's earliest
	duplicates: number // the same address again, in this file or another
	people: ImportPerson[]
}

const SQUARESPACE = {
	email: 'Email',
	optedIn: 'Accepts Email Marketing',
	subscribedSince: 'Email Subscriber Since',
	createdOn: 'Created On',
}
const GOOGLE_FORM = { email: 'Email Address', timestamp: 'Timestamp' }
const OPTED_IN = 'true'
const MISSING_COLUMN = (name: string) => `The file has no "${name}" column`
const FIRST_DATA_ROW = 2

// RFC 4180: quoted fields may hold commas, quotes ("") and line breaks. A BOM is dropped.
export function parseCsv(text: string): string[][] {
	const rows: string[][] = []
	let row: string[] = []
	let field = ''
	let quoted = false
	const input = text.replace(/^\uFEFF/, '')
	for (let i = 0; i < input.length; i++) {
		const ch = input[i]!
		if (quoted) {
			if (ch === '"' && input[i + 1] === '"') {
				field += '"'
				i++
			} else if (ch === '"') quoted = false
			else field += ch
		} else if (ch === '"') quoted = true
		else if (ch === ',') {
			row.push(field)
			field = ''
		} else if (ch === '\n' || ch === '\r') {
			if (ch === '\r' && input[i + 1] === '\n') i++
			row.push(field)
			rows.push(row)
			row = []
			field = ''
		} else field += ch
	}
	if (field || row.length) {
		row.push(field)
		rows.push(row)
	}
	// Blank lines aren't rows
	return rows.filter(r => r.some(cell => cell.trim()))
}

// The rows as records keyed by the header row
function records(text: string, required: string[]) {
	const [header, ...rows] = parseCsv(text)
	if (!header) return []
	for (const name of required) if (!header.includes(name)) throw new Error(MISSING_COLUMN(name))
	return rows.map(r => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])))
}

const MONTHS = [
	'january',
	'february',
	'march',
	'april',
	'may',
	'june',
	'july',
	'august',
	'september',
	'october',
	'november',
	'december',
]
const ZONE_HOURS: Record<string, number> = { EDT: -4, EST: -5 }

// Squarespace: "April 17, 2025 at 12:10:46 PM EDT"
export function parseSquarespaceDate(value: string): Date | null {
	const match =
		/^([A-Za-z]+) (\d{1,2}), (\d{4}) at (\d{1,2}):(\d{2}):(\d{2}) (AM|PM) (EDT|EST)$/.exec(
			value.trim(),
		)
	if (!match) return null
	const [, monthName, day, year, hour, minute, second, half, zone] = match
	const month = MONTHS.indexOf(monthName!.toLowerCase())
	if (month < 0) return null
	const hour24 = (Number(hour) % 12) + (half === 'PM' ? 12 : 0)
	const asUtc = Date.UTC(Number(year), month, Number(day), hour24, Number(minute), Number(second))
	return new Date(asUtc - ZONE_HOURS[zone!]! * 3_600_000)
}

// Google Forms: "9/22/2026 10:22:31", New York time
export function parseGoogleFormDate(value: string): Date | null {
	const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2})$/.exec(value.trim())
	if (!match) return null
	const [, month, day, year, hour, minute, second] = match
	const pad = (n: string) => n.padStart(2, '0')
	const local = `${year}-${pad(month!)}-${pad(day!)}T${pad(hour!)}:${minute}`
	const instant = fromNyInput(local)
	return instant && new Date(instant.getTime() + Number(second) * 1000)
}

// Trimmed and lowercased, as the subscriber table stores it; null if it isn't an email address
export function normaliseEmail(value: string): string | null {
	const parsed = signup.shape.email.safeParse(value)
	return parsed.success ? parsed.data : null
}

interface Candidate {
	row: number
	email: string
	date: Date | null
}

// Valid, de-duplicated (earliest date wins), and dated: a row whose date can't be read gets the
// file's earliest, so nobody looks newer than they are.
function settle(
	candidates: Candidate[],
	source: string,
	rows: number,
	notOptedIn: number,
): ImportReport {
	const report: ImportReport = {
		rows,
		notOptedIn,
		invalidRows: [],
		badDateRows: [],
		duplicates: 0,
		people: [],
	}
	const dates = candidates.map(c => c.date).filter((d): d is Date => d !== null)
	const earliest = dates.length ? new Date(Math.min(...dates.map(d => d.getTime()))) : null
	const byEmail = new Map<string, ImportPerson>()
	for (const c of candidates) {
		const email = normaliseEmail(c.email)
		if (!email) {
			report.invalidRows.push(c.row)
			continue
		}
		const date = c.date ?? earliest
		if (!c.date) report.badDateRows.push(c.row)
		if (!date) {
			report.invalidRows.push(c.row)
			continue
		}
		const seen = byEmail.get(email)
		if (seen) {
			report.duplicates++
			if (date < seen.signedUpAt) seen.signedUpAt = date
			continue
		}
		byEmail.set(email, { email, signedUpAt: date, source })
	}
	report.people = [...byEmail.values()]
	return report
}

// Only the profiles that accepted email marketing (Squarespace's Newsletter list)
export function fromSquarespace(text: string, source: string): ImportReport {
	const all = records(text, Object.values(SQUARESPACE))
	const optedIn = all
		.map((r, i) => ({ r, row: i + FIRST_DATA_ROW }))
		.filter(({ r }) => r[SQUARESPACE.optedIn]!.trim().toLowerCase() === OPTED_IN)
	const candidates = optedIn.map(({ r, row }) => ({
		row,
		email: r[SQUARESPACE.email]!,
		date:
			parseSquarespaceDate(r[SQUARESPACE.subscribedSince]!) ??
			parseSquarespaceDate(r[SQUARESPACE.createdOn]!),
	}))
	return settle(candidates, source, all.length, all.length - optedIn.length)
}

// Everyone who filled in the form: they gave their address to hear about deliveries
export function fromGoogleForm(text: string, source: string): ImportReport {
	const all = records(text, Object.values(GOOGLE_FORM))
	const candidates = all.map((r, i) => ({
		row: i + FIRST_DATA_ROW,
		email: r[GOOGLE_FORM.email]!,
		date: parseGoogleFormDate(r[GOOGLE_FORM.timestamp]!),
	}))
	return settle(candidates, source, all.length, 0)
}

export const READERS: Record<ImportFormat, (text: string, source: string) => ImportReport> = {
	squarespace: fromSquarespace,
	'google-form': fromGoogleForm,
}
