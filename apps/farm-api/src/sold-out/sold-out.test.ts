import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { loadWebhookConfig } from './sold-out.config.js'
import { webhookRoutes } from './sold-out.controller.js'

const settings = {
	signatureKey: 'sig-key',
	url: 'https://farm.example/api/square/webhook',
}
const sign = (body: string, key = settings.signatureKey, url = settings.url) =>
	createHmac('sha256', key)
		.update(url + body)
		.digest('base64')

function app() {
	let kicks = 0
	const routes = webhookRoutes({ ...settings, onCatalogChange: () => kicks++ })
	const post = (body: string, signature?: string) =>
		routes.request('/square/webhook', {
			method: 'POST',
			body,
			headers: {
				'content-type': 'application/json',
				...(signature !== undefined && { 'x-square-hmacsha256-signature': signature }),
			},
		})
	return { post, kicks: () => kicks }
}

const catalogChanged = JSON.stringify({
	type: 'catalog.version.updated',
	data: { object: { catalog_version: { updated_at: '2026-12-07T15:00:00Z' } } },
})

test('webhook: a signed catalog change kicks the sync', async () => {
	const { post, kicks } = app()
	const res = await post(catalogChanged, sign(catalogChanged))
	assert.equal(res.status, 200)
	assert.equal(kicks(), 1)
})

test('webhook: a bad or missing signature is rejected and nothing happens', async () => {
	const { post, kicks } = app()
	for (const signature of [
		undefined,
		'',
		'not base64!',
		sign(catalogChanged, 'other-key'),
		sign(catalogChanged, settings.signatureKey, 'https://elsewhere.example/hook'),
		sign(`${catalogChanged} `), // the body was changed
	]) {
		assert.equal((await post(catalogChanged, signature)).status, 403, String(signature))
	}
	assert.equal(kicks(), 0)
})

test('webhook: other signed events are acknowledged without a sync', async () => {
	const { post, kicks } = app()
	const other = JSON.stringify({ type: 'payment.updated' })
	assert.equal((await post(other, sign(other))).status, 200)
	assert.equal(kicks(), 0)
})

test('webhook: not set up answers 404', async () => {
	const res = await webhookRoutes(undefined).request('/square/webhook', {
		method: 'POST',
		body: '{}',
	})
	assert.equal(res.status, 404)
})

test('webhook settings: both or neither, and the URL must be https', () => {
	assert.equal(loadWebhookConfig({}), null)
	assert.deepEqual(loadWebhookConfig({ SQUARE_WEBHOOK_SIGNATURE_KEY: 'k' }), {
		missing: ['SQUARE_WEBHOOK_URL'],
	})
	assert.deepEqual(
		loadWebhookConfig({
			SQUARE_WEBHOOK_SIGNATURE_KEY: ' k ',
			SQUARE_WEBHOOK_URL: 'https://farm.example/api/square/webhook',
		}),
		{ signatureKey: 'k', url: 'https://farm.example/api/square/webhook' },
	)
	assert.throws(
		() =>
			loadWebhookConfig({
				SQUARE_WEBHOOK_SIGNATURE_KEY: 'k',
				SQUARE_WEBHOOK_URL: 'http://farm.example/api/square/webhook',
			}),
		/https/,
	)
})
