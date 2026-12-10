import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
	fromGoogleForm,
	fromSquarespace,
	parseCsv,
	parseGoogleFormDate,
	parseSquarespaceDate,
} from './subscriber.import.js'

const SQUARESPACE_HEADER =
	'"Email","First Name","Created On","Email Subscriber Since","Accepts Email Marketing"'
const squarespaceRow = (email: string, created: string, since: string, accepts: string) =>
	`"${email}","Jo","${created}","${since}","${accepts}"`

test('CSV: quoted commas, quotes and line breaks, a BOM, CRLF and blank lines', () => {
	const text = '\uFEFFa,b,c\r\n"x, y","say ""hi""","two\nlines"\r\n\r\n1,,3'
	assert.deepEqual(parseCsv(text), [
		['a', 'b', 'c'],
		['x, y', 'say "hi"', 'two\nlines'],
		['1', '', '3'],
	])
})

test('Squarespace dates, in summer and winter time', () => {
	assert.deepEqual(
		parseSquarespaceDate('April 17, 2025 at 12:10:46 PM EDT'),
		new Date('2025-04-17T16:10:46Z'),
	)
	assert.deepEqual(
		parseSquarespaceDate('December 1, 2025 at 9:05:00 AM EST'),
		new Date('2025-12-01T14:05:00Z'),
	)
	assert.deepEqual(
		parseSquarespaceDate('March 3, 2026 at 12:30:00 AM EST'),
		new Date('2026-03-03T05:30:00Z'),
	)
	assert.equal(parseSquarespaceDate(''), null)
	assert.equal(parseSquarespaceDate('Smarch 3, 2026 at 1:00:00 AM EST'), null)
})

test('Google Form dates are New York time', () => {
	assert.deepEqual(parseGoogleFormDate('9/22/2026 10:22:31'), new Date('2026-09-22T14:22:31Z'))
	assert.deepEqual(parseGoogleFormDate('12/1/2026 9:00:05'), new Date('2026-12-01T14:00:05Z'))
	assert.equal(parseGoogleFormDate(''), null)
})

test('Squarespace: only those who accepted email marketing, dated when they subscribed', () => {
	const text = [
		SQUARESPACE_HEADER,
		squarespaceRow(
			'Jo@Example.com ',
			'April 1, 2025 at 9:00:00 AM EDT',
			'April 2, 2025 at 9:00:00 AM EDT',
			'true',
		),
		squarespaceRow('no@example.com', 'April 1, 2025 at 9:00:00 AM EDT', '', 'false'),
		squarespaceRow('sam@example.com', 'May 5, 2025 at 9:00:00 AM EDT', '', 'true'),
		squarespaceRow('not-an-email', 'May 5, 2025 at 9:00:00 AM EDT', '', 'true'),
	].join('\n')
	const report = fromSquarespace(text, 'squarespace')
	assert.equal(report.rows, 4)
	assert.equal(report.notOptedIn, 1)
	assert.deepEqual(report.invalidRows, [5])
	assert.deepEqual(report.people, [
		{
			email: 'jo@example.com',
			signedUpAt: new Date('2025-04-02T13:00:00Z'),
			source: 'squarespace',
		},
		// No subscriber date: when the profile was created
		{
			email: 'sam@example.com',
			signedUpAt: new Date('2025-05-05T13:00:00Z'),
			source: 'squarespace',
		},
	])
})

test('Google Form: everyone, normalised and de-duplicated, earliest date kept', () => {
	const text = [
		'Timestamp,Email Address,Where would you need your deliveries?',
		'9/22/2026 10:00:00,pat@example.com,Astoria',
		'9/20/2026 10:00:00, PAT@example.com ,Astoria',
		',lee@example.com,Bushwick',
		'9/25/2026 10:00:00,,Bushwick',
	].join('\n')
	const report = fromGoogleForm(text, 'winter form')
	assert.equal(report.rows, 4)
	assert.equal(report.duplicates, 1)
	assert.deepEqual(report.invalidRows, [5])
	assert.deepEqual(report.badDateRows, [4])
	assert.deepEqual(report.people, [
		{
			email: 'pat@example.com',
			signedUpAt: new Date('2026-09-20T14:00:00Z'),
			source: 'winter form',
		},
		// No timestamp: the file's earliest, so they never look newer than they are
		{
			email: 'lee@example.com',
			signedUpAt: new Date('2026-09-20T14:00:00Z'),
			source: 'winter form',
		},
	])
})

test('a file without the expected columns is refused', () => {
	assert.throws(
		() => fromGoogleForm('Name,Email Address\nJo,jo@example.com', 'x'),
		/no "Timestamp" column/,
	)
})
