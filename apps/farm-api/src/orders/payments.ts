// Charging the deposit with Square (CreatePayment). The order's ID is the payment's idempotency key,
// so charging the same order again can't charge twice: Square returns the first payment.
import type { SquareClient } from '../square/client.js'

export interface ChargeRequest {
	orderId: string // also the idempotency key and the payment's reference_id
	amountCents: number
	sourceId: string // the card token from the Web Payments SDK
	note: string
	email: string
}

export type ChargeResult =
	| { outcome: 'paid'; paymentId: string }
	// Square answered and nothing was charged: the customer can fix it and try again
	| { outcome: 'declined'; code: string; message: string }
	// No answer: the card may or may not have been charged. Retrying with the same order is safe.
	| { outcome: 'unknown'; detail: string }

export type Charge = (request: ChargeRequest) => Promise<ChargeResult>

// What customers see for Square's decline codes (checked against the sandbox's test tokens).
const MESSAGES: Record<string, string> = {
	GENERIC_DECLINE: 'Your card was declined. Please try another card.',
	CARD_DECLINED: 'Your card was declined. Please try another card.',
	INSUFFICIENT_FUNDS: 'Your card was declined for insufficient funds. Please try another card.',
	CVV_FAILURE: "The security code (CVV) didn't match. Please check it and try again.",
	ADDRESS_VERIFICATION_FAILURE:
		"The ZIP code didn't match your card. Please check it and try again.",
	INVALID_EXPIRATION: "The expiration date isn't right. Please check it and try again.",
	CARD_EXPIRED: 'This card has expired. Please try another card.',
	CARD_TOKEN_USED: 'Please enter your card details again.',
	CARD_TOKEN_EXPIRED: 'Please enter your card details again.',
}
const FALLBACK =
	"The payment didn't go through. Please check your card details or try another card."

type SquareErrorBody = { category?: string; code?: string; detail?: string }

export function squareCharge(
	square: Pick<SquareClient, 'createPayment'>,
	locationId: string,
): Charge {
	return async ({ orderId, amountCents, sourceId, note, email }) => {
		let res: Awaited<ReturnType<typeof square.createPayment>>
		try {
			res = await square.createPayment({
				source_id: sourceId,
				idempotency_key: orderId,
				reference_id: orderId,
				amount_money: { amount: amountCents, currency: 'USD' },
				location_id: locationId,
				note: note.slice(0, 500),
				buyer_email_address: email,
			})
		} catch (err) {
			return { outcome: 'unknown', detail: err instanceof Error ? err.message : String(err) }
		}

		const payment = res.body.payment as { id?: string; status?: string } | undefined
		if (
			res.status === 200 &&
			payment?.id &&
			(payment.status === 'COMPLETED' || payment.status === 'APPROVED')
		) {
			return { outcome: 'paid', paymentId: payment.id }
		}
		// A 4xx answer means Square refused it and nothing was charged; a 5xx means we can't tell.
		if (res.status >= 400 && res.status < 500) {
			const error = ((res.body.errors as SquareErrorBody[] | undefined) ?? [])[0] ?? {}
			const code = error.code ?? 'UNKNOWN'
			// The order's key was used before with a different request (a retry with a new card
			// token): the first attempt may have charged, so this is no proof of a decline.
			if (code === 'IDEMPOTENCY_KEY_REUSED')
				return { outcome: 'unknown', detail: 'idempotency key reused with a different request' }
			// Card problems are the customer's to fix. Anything else (a revoked token, a wrong
			// location) is ours: say so, and log it loudly.
			if (error.category !== 'PAYMENT_METHOD_ERROR' && !code.startsWith('CARD_TOKEN')) {
				console.error(
					`deposit refused by Square for order ${orderId}: HTTP ${res.status} ${error.category} ${code} ${error.detail ?? ''}`,
				)
				return {
					outcome: 'declined',
					code,
					message: "Online payments aren't working right now. Please try again later.",
				}
			}
			return { outcome: 'declined', code, message: MESSAGES[code] ?? FALLBACK }
		}
		return {
			outcome: 'unknown',
			detail: `HTTP ${res.status}, payment status ${payment?.status ?? 'none'}`,
		}
	}
}
