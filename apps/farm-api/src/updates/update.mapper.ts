// A farm update as an email: one Thistledown template, filled in from the admin's form. The body is
// plain text with a little formatting:
// - a blank line starts a new paragraph; a single line break stays a line break
// - lines starting "- " are a bulleted list
// - **bold**, and [link text](https://…)
// Everything is HTML-escaped first, so nothing typed can add its own HTML.
import type { Selectable } from 'kysely'
import type { FarmUpdateTable } from '../database.js'
import type { EmailMessage } from '../notifications/notification.dto.js'
import { escapeHtml } from '../notifications/notification.mapper.js'

type Update = Pick<
	Selectable<FarmUpdateTable>,
	'subject' | 'heading' | 'body' | 'image_url' | 'button_text' | 'button_url'
>

export const FARM_NAME = 'Thistledown Farm'
// CAN-SPAM: every marketing email carries the sender's postal address
export const FARM_POSTAL_ADDRESS = '624 Brownell Road, Bloomville, NY 13739'
export const TEST_PREFIX = '[Test] '
const LOGO_PATH = '/images/logo-full.png'
const WHY_YOU_GET_THIS =
	"You're getting this because you signed up for farm updates or ordered from the farm."
const UNSUBSCRIBE_TEXT = 'Unsubscribe'
// Shown in the admin's preview, where there's no recipient yet
export const PREVIEW_UNSUBSCRIBE_URL = '#unsubscribe'

const COLORS = {
	page: '#f8f0e3',
	card: '#ffffff',
	text: '#2b1d14',
	muted: '#6b5444',
	rust: '#9a4a1c',
	line: '#e8dccb',
}

const LINK = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g
const BOLD = /\*\*([^*\n]+)\*\*/g
const BULLET = /^- +/

// The body's blocks: paragraphs and bulleted lists, as lines
function blocksOf(body: string) {
	return body
		.replace(/\r\n?/g, '\n')
		.split(/\n\s*\n/)
		.map(block => block.split('\n').map(line => line.trimEnd()))
		.filter(lines => lines.some(l => l.trim()))
		.map(lines => ({ list: lines.every(l => BULLET.test(l)), lines }))
}

function inlineHtml(line: string) {
	const link = `color:${COLORS.rust};`
	return escapeHtml(line)
		.replace(LINK, `<a href="$2" style="${link}">$1</a>`)
		.replace(BOLD, '<strong>$1</strong>')
}

const inlineText = (line: string) => line.replace(LINK, '$1 ($2)').replace(BOLD, '$1')

export function bodyHtml(body: string) {
	const p = 'margin:0 0 16px;'
	return blocksOf(body)
		.map(({ list, lines }) => {
			if (!list) return `<p style="${p}">${lines.map(inlineHtml).join('<br>')}</p>`
			const items = lines.map(
				l => `<li style="margin:0 0 6px;">${inlineHtml(l.replace(BULLET, ''))}</li>`,
			)
			return `<ul style="${p}padding-left:22px;">${items.join('')}</ul>`
		})
		.join('')
}

export function bodyText(body: string) {
	return blocksOf(body)
		.map(({ list, lines }) => {
			const shown = list ? lines.map(l => `* ${l.replace(BULLET, '')}`) : lines
			return shown.map(inlineText).join('\n')
		})
		.join('\n\n')
}

function buttonHtml(text: string, url: string) {
	const style = [
		'display:inline-block',
		'padding:12px 22px',
		`background:${COLORS.rust}`,
		'color:#ffffff',
		'text-decoration:none',
		'border-radius:6px',
		'font:bold 16px/1.2 Georgia,serif',
	].join(';')
	const link = `<a href="${escapeHtml(url)}" style="${style}">${escapeHtml(text)}</a>`
	return `<p style="margin:24px 0 8px;text-align:center;">${link}</p>`
}

function imageHtml(url: string, alt: string) {
	const style = 'display:block;width:100%;height:auto;border:0;border-radius:6px;margin:0 0 20px;'
	return `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" style="${style}">`
}

interface Links {
	siteUrl: string | null // null: no logo (the admin's preview without SITE_URL)
	unsubscribeUrl: string
}

export function updateHtml(update: Update, { siteUrl, unsubscribeUrl }: Links) {
	const logo = siteUrl
		? `<a href="${escapeHtml(siteUrl)}"><img src="${escapeHtml(siteUrl + LOGO_PATH)}" ` +
			`alt="${FARM_NAME}" width="110" style="width:110px;height:auto;border:0;"></a>`
		: `<span style="font:bold 20px Georgia,serif;color:${COLORS.text};">${FARM_NAME}</span>`
	const footer = `font-size:13px;line-height:1.5;color:${COLORS.muted};margin:0 0 6px;`
	return [
		'<!doctype html><html lang="en"><head><meta charset="utf-8">',
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		`<title>${escapeHtml(update.subject)}</title></head>`,
		`<body style="margin:0;padding:24px 12px;background:${COLORS.page};">`,
		'<div style="max-width:580px;margin:0 auto;">',
		`<div style="text-align:center;padding:0 0 18px;">${logo}</div>`,
		`<div style="background:${COLORS.card};border-radius:8px;padding:28px 26px;`,
		`font:16px/1.6 Georgia,serif;color:${COLORS.text};">`,
		update.image_url ? imageHtml(update.image_url, update.heading) : '',
		`<h1 style="font-size:26px;line-height:1.25;margin:0 0 18px;color:${COLORS.text};">`,
		`${escapeHtml(update.heading)}</h1>`,
		bodyHtml(update.body),
		update.button_text && update.button_url
			? buttonHtml(update.button_text, update.button_url)
			: '',
		'</div>',
		`<div style="text-align:center;padding:18px 12px 0;font-family:Georgia,serif;">`,
		`<p style="${footer}">${FARM_NAME} · ${escapeHtml(FARM_POSTAL_ADDRESS)}</p>`,
		`<p style="${footer}">${escapeHtml(WHY_YOU_GET_THIS)} `,
		`<a href="${escapeHtml(unsubscribeUrl)}" style="color:${COLORS.muted};">`,
		`${UNSUBSCRIBE_TEXT}</a></p>`,
		'</div></div></body></html>',
	].join('')
}

export function updateText(update: Update, unsubscribeUrl: string) {
	const button =
		update.button_text && update.button_url ? [`${update.button_text}: ${update.button_url}`] : []
	return [
		update.heading,
		'',
		bodyText(update.body),
		...(button.length ? ['', ...button] : []),
		'',
		'--',
		`${FARM_NAME} · ${FARM_POSTAL_ADDRESS}`,
		WHY_YOU_GET_THIS,
		`${UNSUBSCRIBE_TEXT}: ${unsubscribeUrl}`,
	].join('\n')
}

// The site's page asks before unsubscribing (scanners open links); mail clients' own unsubscribe
// button posts straight to the API (RFC 8058 one-click).
export const unsubscribePageUrl = (siteUrl: string, token: string) =>
	`${siteUrl}/unsubscribe?token=${token}`
const oneClickUrl = (siteUrl: string, token: string) => `${siteUrl}/api/unsubscribe?token=${token}`

export function toUpdateEmail(
	update: Update,
	to: { email: string; token: string; test: boolean },
	siteUrl: string,
): EmailMessage {
	const unsubscribeUrl = unsubscribePageUrl(siteUrl, to.token)
	const prefix = to.test ? TEST_PREFIX : ''
	return {
		to: to.email,
		subject: prefix + update.subject,
		html: updateHtml(update, { siteUrl, unsubscribeUrl }),
		text: updateText(update, unsubscribeUrl),
		headers: {
			'List-Unsubscribe': `<${oneClickUrl(siteUrl, to.token)}>`,
			'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
		},
	}
}
