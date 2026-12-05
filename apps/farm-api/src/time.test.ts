import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatNy, formatWindow, fromNyInput, toNyInput } from './time.js'

test('New York input to an instant, in winter and summer', () => {
	assert.equal(fromNyInput('2026-12-10T18:00')?.toISOString(), '2026-12-10T23:00:00.000Z') // EST, UTC-5
	assert.equal(fromNyInput('2026-07-04T09:30')?.toISOString(), '2026-07-04T13:30:00.000Z') // EDT, UTC-4
})

test('either side of the DST changes', () => {
	// Clocks go forward 2026-03-08 02:00 EST -> 03:00 EDT
	assert.equal(fromNyInput('2026-03-08T01:30')?.toISOString(), '2026-03-08T06:30:00.000Z')
	assert.equal(fromNyInput('2026-03-08T03:30')?.toISOString(), '2026-03-08T07:30:00.000Z')
	// Clocks go back 2026-11-01 02:00 EDT -> 01:00 EST
	assert.equal(fromNyInput('2026-11-01T00:30')?.toISOString(), '2026-11-01T04:30:00.000Z')
	assert.equal(fromNyInput('2026-11-01T03:00')?.toISOString(), '2026-11-01T08:00:00.000Z')
})

test('round-trips through the form value', () => {
	for (const value of ['2026-12-10T18:00', '2026-07-04T09:30', '2027-01-01T00:00']) {
		assert.equal(toNyInput(fromNyInput(value)!), value)
	}
})

test('rejects anything that is not a datetime-local value', () => {
	for (const bad of ['', 'tomorrow', '2026-12-10', '2026-13-01T10:00', '2026-12-10T25:00', '2026-12-10 18:00']) {
		assert.equal(fromNyInput(bad), null, bad)
	}
})

test('formats in New York time', () => {
	const start = new Date('2027-01-10T15:00:00Z')
	assert.equal(formatNy(start), 'Sun, Jan 10, 10:00 AM')
	assert.equal(formatWindow(start, new Date('2027-01-10T17:00:00Z')), 'Sun, Jan 10, 10:00 AM – 12:00 PM')
	assert.equal(formatWindow(start, new Date('2027-01-11T15:00:00Z')), 'Sun, Jan 10, 10:00 AM – Mon, Jan 11, 10:00 AM')
})
