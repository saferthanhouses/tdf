import type { Context } from 'hono'

// Caddy appends the client's address to X-Forwarded-For; only Caddy can reach this service, so the
// last entry is the real client. Locally there's no header and everyone shares one bucket.
export function clientIp(c: Context) {
	return c.req.header('x-forwarded-for')?.split(',').pop()?.trim() || 'local'
}
