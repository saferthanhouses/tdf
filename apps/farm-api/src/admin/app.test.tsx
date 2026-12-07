/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import { createAdminApp } from './app.js'

// These requests are refused before the database is used, so no database is needed.
const app = createAdminApp({ db: {} as Kysely<Database>, square: { ok: false, missing: ['SQUARE_ACCESS_TOKEN'] } })
const post = (headers: Record<string, string>) =>
	app.request('http://farm-admin.tailnet.ts.net/runs', {
		method: 'POST',
		body: new URLSearchParams({ name: 'Run' }),
		headers: { host: 'farm-admin.tailnet.ts.net', ...headers },
	})

test('a form posted from another site is refused (CSRF)', async () => {
	const res = await post({ origin: 'https://evil.example' })
	assert.equal(res.status, 403)
})

test('a POST without an Origin header is refused', async () => {
	assert.equal((await post({})).status, 403)
	assert.equal((await post({ origin: 'null' })).status, 403)
})

// Getting past the check means failing later on the fake database: anything but 403 proves the point.
test('the same origin is allowed through, even though Tailscale serve proxies over plain http', async () => {
	assert.notEqual((await post({ origin: 'https://farm-admin.tailnet.ts.net' })).status, 403)
})

test('browsers that send Sec-Fetch-Site: same-origin pass whatever the proxy did to Host', async () => {
	const res = await post({ 'sec-fetch-site': 'same-origin', host: 'farm-admin:3003', origin: 'https://farm-admin.tailnet.ts.net' })
	assert.notEqual(res.status, 403)
})

test('Sec-Fetch-Site from another site is refused even with a matching Origin', async () => {
	const res = await post({ 'sec-fetch-site': 'cross-site', origin: 'https://farm-admin.tailnet.ts.net' })
	assert.equal(res.status, 403)
})

test('a proxy that sets X-Forwarded-Host is accepted', async () => {
	const res = await post({ host: 'farm-admin:3003', 'x-forwarded-host': 'farm-admin.tailnet.ts.net', origin: 'https://farm-admin.tailnet.ts.net' })
	assert.notEqual(res.status, 403)
})
