// A one-event iCalendar file (RFC 5545), for the pickup window. Times are written in UTC, which
// every calendar app converts to the reader's time zone.

export interface CalendarEvent {
	uid: string // stable, so re-sending updates the same event instead of adding another
	stamp: Date // when the event was created; fixed, so the same order makes the same file
	start: Date
	end: Date
	summary: string
	location: string
	description: string
}

const CRLF = '\r\n'
const MAX_LINE_OCTETS = 75

// 20261212T150000Z
const utc = (date: Date) =>
	date
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d{3}/, '')

// Text values escape backslashes, semicolons, commas and newlines.
const text = (value: string) =>
	value.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')

// Lines longer than 75 bytes continue on the next line after a space, never splitting a character.
function fold(line: string) {
	const parts: string[] = []
	let current = ''
	for (const char of line) {
		const limit = parts.length ? MAX_LINE_OCTETS - 1 : MAX_LINE_OCTETS
		if (Buffer.byteLength(current + char) > limit) {
			parts.push(current)
			current = ''
		}
		current += char
	}
	parts.push(current)
	return parts.join(`${CRLF} `)
}

export function calendarFile(event: CalendarEvent) {
	const lines = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//Thistledown Farm//Orders//EN',
		'METHOD:PUBLISH',
		'BEGIN:VEVENT',
		`UID:${event.uid}`,
		`DTSTAMP:${utc(event.stamp)}`,
		`DTSTART:${utc(event.start)}`,
		`DTEND:${utc(event.end)}`,
		`SUMMARY:${text(event.summary)}`,
		`LOCATION:${text(event.location)}`,
		`DESCRIPTION:${text(event.description)}`,
		'END:VEVENT',
		'END:VCALENDAR',
	]
	return lines.map(fold).join(CRLF) + CRLF
}
