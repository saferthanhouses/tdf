import { test } from 'node:test'
import assert from 'node:assert/strict'
import { paymentsForBrowser } from './order.config.js'
import { squareCharge, type ChargeRequest } from './payments.js'

// Responses as the Square sandbox returned them for its test tokens (cnon:card-nonce-ok, -declined, …).
const answer = (status: number, body: Record<string, unknown>) => async () => ({ status, body })
const decline = (category: string, code: string) =>
	answer(400, {
		payment: { id: 'P', status: 'FAILED' },
		errors: [{ category, code, detail: `Authorization error: '${code}'` }],
	})
const request: ChargeRequest = {
	orderId: 'ORDER-UUID',
	amountCents: 2500,
	sourceId: 'cnon:x',
	note: 'Deposit – order #ABC234 – Run/Stop',
	email: 'pat@example.com',
}

test('the payment request: deposit in cents at the location, keyed and referenced by the order', async () => {
	let sent: Record<string, unknown> | undefined
	const charge = squareCharge(
		{
			createPayment: async body => {
				sent = body
				return { status: 200, body: { payment: { id: 'PAY', status: 'COMPLETED' } } }
			},
		},
		'ONLINE',
	)
	assert.deepEqual(await charge(request), { outcome: 'paid', paymentId: 'PAY' })
	assert.deepEqual(sent, {
		source_id: 'cnon:x',
		idempotency_key: 'ORDER-UUID',
		reference_id: 'ORDER-UUID',
		amount_money: { amount: 2500, currency: 'USD' },
		location_id: 'ONLINE',
		note: 'Deposit – order #ABC234 – Run/Stop',
		buyer_email_address: 'pat@example.com',
	})
})

test('card declines are declined, with a message the customer can act on', async () => {
	const cases: [string, RegExp][] = [
		['GENERIC_DECLINE', /declined.*another card/],
		['CVV_FAILURE', /security code/],
		['ADDRESS_VERIFICATION_FAILURE', /ZIP code/],
		['INVALID_EXPIRATION', /expiration date/],
		['SOMETHING_NEW', /didn't go through/],
	]
	for (const [code, message] of cases) {
		const result = await squareCharge(
			{ createPayment: decline('PAYMENT_METHOD_ERROR', code) },
			'ONLINE',
		)(request)
		assert.equal(result.outcome, 'declined', code)
		assert.match(result.outcome === 'declined' ? result.message : '', message, code)
	}
})

test('a used card token asks for the card again', async () => {
	const result = await squareCharge(
		{ createPayment: decline('INVALID_REQUEST_ERROR', 'CARD_TOKEN_USED') },
		'ONLINE',
	)(request)
	assert.deepEqual(result, {
		outcome: 'declined',
		code: 'CARD_TOKEN_USED',
		message: 'Please enter your card details again.',
	})
})

test("a refusal that isn't about the card (e.g. a revoked token) doesn't blame the card", async () => {
	const result = await squareCharge(
		{
			createPayment: answer(401, {
				errors: [{ category: 'AUTHENTICATION_ERROR', code: 'UNAUTHORIZED' }],
			}),
		},
		'ONLINE',
	)(request)
	assert.equal(result.outcome, 'declined')
	assert.match(result.outcome === 'declined' ? result.message : '', /payments aren't working/)
})

test('a reused payment key with a different request is unknown, not a decline: the first may have charged', async () => {
	const result = await squareCharge(
		{ createPayment: decline('INVALID_REQUEST_ERROR', 'IDEMPOTENCY_KEY_REUSED') },
		'ONLINE',
	)(request)
	assert.equal(result.outcome, 'unknown')
})

test('no answer, or a server error, is unknown: the order must stay pending', async () => {
	const failing = squareCharge(
		{
			createPayment: async () => {
				throw new Error('request failed (timeout)')
			},
		},
		'ONLINE',
	)
	assert.equal((await failing(request)).outcome, 'unknown')
	assert.equal(
		(await squareCharge({ createPayment: answer(502, {}) }, 'ONLINE')(request)).outcome,
		'unknown',
	)
	assert.equal(
		(
			await squareCharge(
				{ createPayment: answer(500, { errors: [{ category: 'API_ERROR' }] }) },
				'ONLINE',
			)(request)
		).outcome,
		'unknown',
	)
})

test("the browser gets the application, location and the environment's SDK", () => {
	const square = { token: 'secret', locationId: 'L', applicationId: 'sandbox-sq0idb-x' }
	assert.deepEqual(paymentsForBrowser({ ...square, environment: 'sandbox' }), {
		applicationId: 'sandbox-sq0idb-x',
		locationId: 'L',
		sdkUrl: 'https://sandbox.web.squarecdn.com/v1/square.js',
	})
	assert.equal(
		paymentsForBrowser({ ...square, environment: 'production' }).sdkUrl,
		'https://web.squarecdn.com/v1/square.js',
	)
	assert.ok(
		!JSON.stringify(paymentsForBrowser({ ...square, environment: 'production' })).includes(
			'secret',
		),
	)
})
