// What the order API takes and returns: the request schema (validated in the controller) and the
// response shapes (built by the mapper). Square and the database shapes stay out of these.
import { z } from 'zod'
import type { MenuPricing } from '../database.js'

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
	idempotencyKey: z.string().min(8).max(64),
})
export type OrderInput = z.infer<typeof orderInput>

// POST /api/orders response: the order as placed
export interface PlacedOrder {
	orderNumber: string
	status: 'pending'
	run: { name: string; deadlineText: string }
	stop: { name: string; address: string; windowText: string }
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
	description: string | null
	imageUrls: string[]
	variations: MenuVariation[]
}

export interface MenuStop {
	id: number
	name: string
	address: string
	pickupStart: string // ISO
	pickupEnd: string // ISO
	windowText: string // "Sat, Jan 10, 10:00 AM – 12:00 PM"
}

// GET /api/order-menu response: what /order shows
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
