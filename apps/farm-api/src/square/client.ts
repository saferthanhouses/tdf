// A small Square API client: plain fetch with a pinned API version, so a Square API update can't
// change responses under us without a code change. Errors include Square's error codes but never
// the access token.
import { randomUUID } from 'node:crypto'

export const SQUARE_VERSION = '2026-11-18'

export type SquareEnvironment = 'production' | 'sandbox'

export class SquareError extends Error {}

type Json = Record<string, unknown>

export function squareClient({
	token,
	environment,
	fetch = globalThis.fetch,
}: {
	token: string
	environment: SquareEnvironment
	fetch?: typeof globalThis.fetch
}) {
	const base = environment === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com'

	async function request(method: 'GET' | 'POST', path: string, body?: Json): Promise<Json> {
		let res: Response
		try {
			res = await fetch(base + path, {
				method,
				headers: {
					Authorization: `Bearer ${token}`,
					'Square-Version': SQUARE_VERSION,
					'Content-Type': 'application/json',
					Accept: 'application/json',
				},
				body: body && JSON.stringify(body),
			})
		} catch (err) {
			throw new SquareError(`${method} ${path}: request failed (${(err as Error).message})`)
		}
		const text = await res.text()
		let json: Json
		try {
			json = JSON.parse(text) as Json
		} catch {
			throw new SquareError(`${method} ${path}: HTTP ${res.status}, response isn't JSON`)
		}
		const errors = (json.errors ?? []) as { code?: string; detail?: string }[]
		if (!res.ok || errors.length) {
			const detail = errors.map(e => `${e.code}${e.detail ? `: ${e.detail}` : ''}`).join('; ')
			throw new SquareError(`${method} ${path}: HTTP ${res.status}${detail ? ` (${detail})` : ''}`)
		}
		return json
	}

	return {
		// Every catalog object of these types, following the pagination cursor (100 per page).
		// ListCatalog never returns deleted objects.
		async listCatalog(types: string[]): Promise<unknown[]> {
			const objects: unknown[] = []
			let cursor: string | undefined
			do {
				const query = new URLSearchParams({ types: types.join(',') })
				if (cursor) query.set('cursor', cursor)
				const page = await request('GET', `/v2/catalog/list?${query}`)
				objects.push(...((page.objects as unknown[] | undefined) ?? []))
				cursor = page.cursor as string | undefined
			} while (cursor)
			return objects
		},

		// These catalog objects by ID (up to 1000). Deleted or unknown IDs are simply missing.
		async batchRetrieve(objectIds: string[]): Promise<unknown[]> {
			if (!objectIds.length) return []
			const res = await request('POST', '/v2/catalog/batch-retrieve', { object_ids: objectIds, include_related_objects: false })
			return (res.objects as unknown[] | undefined) ?? []
		},

		// CreatePayment, returning Square's answer as is: a declined card is an answer, not an error.
		// Throws SquareError only when there's no answer (network failure, or a response that isn't
		// JSON), when nobody knows whether the card was charged.
		async createPayment(body: Json): Promise<{ status: number; body: Json }> {
			let res: Response
			try {
				res = await fetch(`${base}/v2/payments`, {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${token}`,
						'Square-Version': SQUARE_VERSION,
						'Content-Type': 'application/json',
						Accept: 'application/json',
					},
					body: JSON.stringify(body),
					signal: AbortSignal.timeout(30_000),
				})
			} catch (err) {
				throw new SquareError(`POST /v2/payments: request failed (${(err as Error).message})`)
			}
			try {
				return { status: res.status, body: JSON.parse(await res.text()) as Json }
			} catch {
				throw new SquareError(`POST /v2/payments: HTTP ${res.status}, response isn't JSON`)
			}
		},

		async upsertCatalogObject(object: Json): Promise<Json> {
			return request('POST', '/v2/catalog/object', { idempotency_key: randomUUID(), object })
		},
	}
}

export type SquareClient = ReturnType<typeof squareClient>
