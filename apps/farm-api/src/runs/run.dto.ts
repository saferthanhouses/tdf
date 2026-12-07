// What the admin's run and stop forms send (validated in the controller) and what the service
// takes. Forms post strings: times are New York datetime-local values, the deposit is in dollars.
import { z } from 'zod'
import { fromNyInput } from '../time.js'

const DEPOSIT_FORMAT = 'Enter the deposit in dollars, e.g. 25'

// "2026-12-10T18:00" in New York -> the instant
const nyTime = (label: string) =>
	z
		.string()
		.default('')
		.transform((value, ctx) => {
			const date = fromNyInput(value)
			if (date) return date
			ctx.addIssue({ code: 'custom', message: `Enter the ${label} as a date and time` })
			return z.NEVER
		})

// "$1,025.50" -> 102550
const dollarsToCents = z
	.string()
	.default('')
	.transform((value, ctx) => {
		const n = Number(value.replace(/[$,\s]/g, ''))
		if (value.trim() && Number.isFinite(n)) return Math.round(n * 100)
		ctx.addIssue({ code: 'custom', message: DEPOSIT_FORMAT })
		return z.NEVER
	})

// Names and addresses are checked by the service, which owns the rules; here only the shapes.
export const runForm = z
	.object({
		name: z.string().default(''),
		order_deadline: nyTime('order deadline'),
		deposit: dollarsToCents,
	})
	.transform(f => ({ name: f.name, orderDeadline: f.order_deadline, depositCents: f.deposit }))
export type RunInput = z.output<typeof runForm>

export const stopForm = z
	.object({
		name: z.string().default(''),
		address: z.string().default(''),
		pickup_start: nyTime('pickup start'),
		pickup_end: nyTime('pickup end'),
	})
	.transform(f => ({
		name: f.name,
		address: f.address,
		pickupStart: f.pickup_start,
		pickupEnd: f.pickup_end,
	}))
export type StopInput = z.output<typeof stopForm>

export const moveForm = z.object({ direction: z.enum(['up', 'down']).catch('down') })
