// What the order API takes and returns: the request schema (validated in the controller) and the
// response shapes (built by the mapper). Square and the database shapes stay out of these.
import { z } from 'zod'
import type { MenuPricing, OrderMessageKind, OrderStatus } from '../database.js'

// 10 digits, optionally with a leading 1 and any punctuation: US numbers only.
const phone = z
	.string()
	.trim()
	.transform(s => s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''))
	.refine(d => /^[2-9]\d{2}[2-9]\d{6}$/.test(d), 'Enter a 10-digit US phone number')
	.transform(d => `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`)

// POST /api/orders
export const orderInput = z.object({
	runId: z.number().int().positive(),
	stopId: z.number().int().positive(),
	lines: z
		.array(
			z.object({ variationId: z.string().min(1).max(64), qty: z.number().int().min(1).max(999) }),
		)
		.min(1, 'Choose at least one item')
		.max(100)
		.refine(
			ls => new Set(ls.map(l => l.variationId)).size === ls.length,
			'Each item can only be listed once',
		),
	name: z.string().trim().min(1, 'Enter your name').max(255),
	email: z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')),
	phone,
	// One per attempt: a repeat of the same attempt (double click, network retry) can't order twice
	idempotencyKey: z.string().min(8).max(64),
	// From the Web Payments SDK's card form; the card itself never reaches us
	cardToken: z.string().min(1, 'Enter your card details').max(500),
	// Ticked "Send me farm updates": added to the list once the order is placed
	updates: z.boolean().optional(),
})
export type OrderInput = z.infer<typeof orderInput>

// POST /api/orders response: the order as placed, its deposit paid
export interface PlacedOrder {
	orderNumber: string
	status: 'confirmed'
	run: { name: string; deadlineText: string }
	stop: { name: string; address: string; instructions: string | null; windowText: string }
	lines: {
		variationId: string
		itemName: string
		variationName: string
		qty: number
		pricing: MenuPricing
		estPriceCents: number // each
		lineTotalCents: number
	}[]
	estTotalCents: number
	depositCents: number
	balanceCents: number // estimated, paid at pickup
}

export interface MenuVariation {
	id: string
	name: string
	pricing: MenuPricing
	unitPriceCents: number
	avgWeightLb: number | null
	estPriceCents: number
	priceText: string // "$12.00", or "~$65.25 (about 4.5 lb at $14.50/lb), final price by weight"
	maxQty: number | null
	soldOut: boolean
}

export interface MenuItem {
	squareItemId: string
	name: string
	category: string | null // the heading it's listed under; null: none ("Other")
	description: string | null
	imageUrls: string[]
	variations: MenuVariation[]
}

export interface MenuStop {
	id: number
	name: string
	address: string
	instructions: string | null // how to find the pickup; may have line breaks
	pickupStart: string // ISO
	pickupEnd: string // ISO
	windowText: string // "Sat, Jan 10, 10:00 AM – 12:00 PM"
}

// For Square's card form on /order (public values only)
export interface BrowserPayments {
	applicationId: string
	locationId: string
	sdkUrl: string // the Web Payments SDK, sandbox or production
}

// GET /api/order-menu response (with `enabled` and `payments`, see the controller): what /order shows
export interface OrderMenu {
	run: {
		id: number
		name: string
		orderDeadline: string // ISO
		deadlineText: string // "Thu, Jan 8, 8:00 PM"
		depositCents: number // also the order minimum
		stops: MenuStop[]
		items: MenuItem[]
	} | null
}

// --- The admin's orders list (farm-admin, over Tailscale)

export type MessageState = 'pending' | 'sent' | 'failed' | 'skipped' | 'none'

export interface AdminOrder {
	id: string
	orderNumber: string
	status: OrderStatus
	placedText: string // "Thu, Dec 10, 7:34 PM"
	name: string
	email: string
	phone: string
	stopName: string
	lines: { text: string; totalText: string }[] // "2 × Lamb leg (Bone-in)", "~$130.50"
	estTotalText: string
	depositText: string
	balanceText: string
	squarePaymentId: string | null
	// Where each message got to; detail explains a failure or a skip
	messages: { kind: OrderMessageKind; state: MessageState; detail: string | null }[]
}

export interface RunOrders {
	confirmed: AdminOrder[] // grouped by stop, in route order
	// Attempts whose payment failed or never got an answer: for "my payment didn't work" questions
	unpaid: AdminOrder[]
	totals: { orders: number; items: number; depositsText: string; estTotalText: string }
}

// The run's pick list: what to bring, then each stop's orders. A printable admin page, and emailed
// when ordering closes.
export interface PickList {
	runId: number
	runName: string
	deadlineText: string
	// Totals per item variation across the run, in menu order: "Lamb leg (Bone-in)", 7
	items: { name: string; qty: number; byWeight: boolean }[]
	stops: {
		name: string
		address: string
		instructions: string | null
		windowText: string
		orders: AdminOrder[] // confirmed orders only
	}[]
	totals: RunOrders['totals'] & { balanceText: string }
}
