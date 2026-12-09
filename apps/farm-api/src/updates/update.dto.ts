// Farm update emails: the admin's forms (validated in the controller) and the shapes the pages show.
import { z } from 'zod'
import type { UpdateAudience, UpdateStatus } from '../database.js'

export const AUDIENCES: UpdateAudience[] = ['subscribers', 'customers', 'everyone']
export const AUDIENCE_LABELS: Record<UpdateAudience, string> = {
	subscribers: 'Farm updates subscribers',
	customers: 'Past customers',
	everyone: 'Everyone: subscribers and past customers',
}

// The audience page's filters. Customers are anyone with a paid order, subscribed or not.
export const CONTACT_FILTERS = [
	'all',
	'subscribers',
	'customers',
	'customers_only',
	'unsubscribed',
] as const
export type ContactFilter = (typeof CONTACT_FILTERS)[number]
export const CONTACT_FILTER_LABELS: Record<ContactFilter, string> = {
	all: 'Everyone we can email',
	subscribers: 'Subscribers',
	customers: 'Past customers',
	customers_only: "Customers who didn't subscribe",
	unsubscribed: 'Unsubscribed',
}

export const MAX_BODY = 20_000
const MISSING_SUBJECT = 'Give it a subject'
const MISSING_HEADING = 'Give it a heading'
const MISSING_BODY = 'Write the message'
const BAD_URL = 'Links must be full web addresses, starting https://'
const BUTTON_NEEDS_BOTH = 'A button needs both its text and its link'
const BAD_AUDIENCE = 'Choose who it goes to'
const BAD_TIME = 'Choose a date and time to send it'

const text = (max: number, missing: string) => z.string().trim().min(1, missing).max(max)
// Empty means unset; anything else must be a web address
const optionalUrl = z
	.string()
	.trim()
	.max(1000)
	.transform(s => s || null)
	.refine(s => s === null || /^https?:\/\/[^\s"<>]+$/i.test(s), BAD_URL)
const optionalText = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.transform(s => s || null)

// The draft form. Saved as typed; only a send needs it complete, and the schema already says so.
export const updateForm = z
	.object({
		subject: text(200, MISSING_SUBJECT),
		heading: text(200, MISSING_HEADING),
		body: z.string().trim().min(1, MISSING_BODY).max(MAX_BODY),
		image_url: optionalUrl.default(''),
		button_text: optionalText(100).default(''),
		button_url: optionalUrl.default(''),
		audience: z.enum(AUDIENCES, BAD_AUDIENCE),
	})
	.refine(u => (u.button_text === null) === (u.button_url === null), BUTTON_NEEDS_BOTH)
export type UpdateFields = z.output<typeof updateForm>

// "Schedule": a New York date and time from a datetime-local input
export const scheduleForm = z.object({ send_at: z.string().trim().min(1, BAD_TIME) })

// A contact on the audience page: everything we know about one address
export interface Contact {
	email: string
	subscribed: boolean
	source: string | null // the page they signed up on
	subscribedAt: Date | null
	unsubscribed: boolean
	orders: number // paid orders
	lastOrderAt: Date | null
}

// An update in the list, with how its sending went
export interface UpdateSummary {
	id: number
	subject: string
	audience: UpdateAudience
	status: UpdateStatus
	send_at: Date | null
	finished_at: Date | null
	sent: number
	pending: number
	failed: number
}
