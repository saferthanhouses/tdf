// Times are stored as timestamptz and entered and shown in New York time, whatever the server's
// time zone. Form inputs use <input type="datetime-local"> values: "2026-12-10T18:00".
export const TIME_ZONE = 'America/New_York'

const partsFormat = new Intl.DateTimeFormat('en-US', {
	timeZone: TIME_ZONE,
	hourCycle: 'h23',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit',
	hour: '2-digit',
	minute: '2-digit',
	second: '2-digit',
})

function nyParts(date: Date) {
	const p = Object.fromEntries(partsFormat.formatToParts(date).map(x => [x.type, x.value]))
	return { y: +p.year!, m: +p.month!, d: +p.day!, h: +p.hour!, mi: +p.minute!, s: +p.second! }
}

// New York's offset from UTC at this instant, in ms (e.g. -5h in winter, -4h in summer).
function offsetMs(date: Date) {
	const whole = new Date(Math.floor(date.getTime() / 1000) * 1000)
	const { y, m, d, h, mi, s } = nyParts(whole)
	return Date.UTC(y, m - 1, d, h, mi, s) - whole.getTime()
}

// "2026-12-10T18:00" in New York -> the instant, or null if it isn't that shape.
export function fromNyInput(value: string): Date | null {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim())
	if (!match) return null
	const [y, m, d, h, mi] = match.slice(1).map(Number) as [number, number, number, number, number]
	if (m < 1 || m > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null
	const asUtc = Date.UTC(y, m - 1, d, h, mi)
	// Two passes find the right offset either side of a DST change.
	let instant = asUtc - offsetMs(new Date(asUtc))
	instant = asUtc - offsetMs(new Date(instant))
	return new Date(instant)
}

const pad = (n: number) => String(n).padStart(2, '0')

// The instant as a New York datetime-local value, for pre-filling forms.
export function toNyInput(date: Date): string {
	const { y, m, d, h, mi } = nyParts(date)
	return `${y}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(mi)}`
}

// The New York date of an instant: "2026-12-10"
export const nyDate = (date: Date) => toNyInput(date).slice(0, 10)

// A date n days later (or earlier): "2026-12-10", -1 -> "2026-12-09"
export function shiftDay(day: string, days: number) {
	const [y, m, d] = day.split('-').map(Number) as [number, number, number]
	return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

const dateTimeFormat = new Intl.DateTimeFormat('en-US', {
	timeZone: TIME_ZONE,
	weekday: 'short',
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
})
const timeFormat = new Intl.DateTimeFormat('en-US', {
	timeZone: TIME_ZONE,
	hour: 'numeric',
	minute: '2-digit',
})

const dateFormat = new Intl.DateTimeFormat('en-US', {
	timeZone: TIME_ZONE,
	weekday: 'short',
	month: 'short',
	day: 'numeric',
})

// "Thu, Jan 8, 8:00 PM"
export const formatNy = (date: Date) => dateTimeFormat.format(date)

// "Thu, Jan 8"
export const formatNyDate = (date: Date) => dateFormat.format(date)

// "Sat, Jan 10, 10:00 AM – 12:00 PM" (both ends on the same day), else both in full.
export function formatWindow(start: Date, end: Date) {
	const sameDay = toNyInput(start).slice(0, 10) === toNyInput(end).slice(0, 10)
	return `${formatNy(start)} – ${sameDay ? timeFormat.format(end) : formatNy(end)}`
}
