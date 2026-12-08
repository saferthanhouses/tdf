// A contact form message to the email the farm receives. Replies go straight to the visitor.
import type { EmailMessage } from '../notifications/notification.dto.js'
import {
	escapeHtml,
	htmlEmail,
	htmlLines,
	paragraph,
} from '../notifications/notification.mapper.js'
import type { ContactMessage } from './contact.dto.js'

const SUBJECT_PREFIX = 'Website message from'
const REPLY_HINT = 'Reply to this email to answer them.'
const MUTED = 'font-size:13px;color:#6b625a;'

// Names go in the subject and heading: one line, whatever was typed
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

export function toContactEmail(message: ContactMessage, ownerEmail: string): EmailMessage {
	const name = oneLine(message.name)
	const heading = `Message from ${name}`
	const from =
		`${escapeHtml(name)} &lt;<a href="mailto:${escapeHtml(message.email)}">` +
		`${escapeHtml(message.email)}</a>&gt;`

	return {
		to: ownerEmail,
		replyTo: message.email,
		subject: `${SUBJECT_PREFIX} ${name}`,
		html: htmlEmail(heading, [
			paragraph(`<strong>From:</strong> ${from}`),
			paragraph(htmlLines(message.message)),
			paragraph(escapeHtml(REPLY_HINT), MUTED),
		]),
		text: [
			`${name} <${message.email}> sent a message through the website's contact form:`,
			'',
			message.message,
			'',
			REPLY_HINT,
		].join('\n'),
	}
}
