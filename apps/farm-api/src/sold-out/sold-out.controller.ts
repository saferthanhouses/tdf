// POST /api/square/webhook: Square says the catalog changed (catalog.version.updated), so sync
// sold-out now. HTTP only: check the signature, then kick the sync. The webhook carries no catalog
// data, and the sync asks Square itself, so a forged call could at most cause an extra sync; the
// signature check stops even that.
import { createHmac, timingSafeEqual } from 'node:crypto'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { WebhookSettings } from './sold-out.config.js'

const MAX_BODY_BYTES = 256 * 1024
const SIGNATURE_HEADER = 'x-square-hmacsha256-signature'
const CATALOG_CHANGED = 'catalog.version.updated'

export interface WebhookDeps extends WebhookSettings {
	onCatalogChange: () => void
}

// Square signs the subscription's URL followed by the raw body: HMAC-SHA256, base64.
export function signatureValid(settings: WebhookSettings, body: string, signature: string) {
	const expected = createHmac('sha256', settings.signatureKey)
		.update(settings.url + body)
		.digest()
	const given = Buffer.from(signature, 'base64')
	return given.length === expected.length && timingSafeEqual(given, expected)
}

export function webhookRoutes(webhook: WebhookDeps | undefined) {
	const routes = new Hono()

	routes.post('/square/webhook', bodyLimit({ maxSize: MAX_BODY_BYTES }), async c => {
		if (!webhook) return c.json({ error: 'not set up' }, 404)
		const body = await c.req.text()
		if (!signatureValid(webhook, body, c.req.header(SIGNATURE_HEADER) ?? '')) {
			return c.json({ error: 'bad signature' }, 403)
		}
		let type: unknown
		try {
			type = (JSON.parse(body) as { type?: unknown }).type
		} catch {
			return c.json({ error: 'not JSON' }, 400)
		}
		if (type === CATALOG_CHANGED) webhook.onCatalogChange()
		// Any other event the subscription sends: acknowledged, so Square doesn't retry it
		return c.json({ ok: true })
	})

	return routes
}
