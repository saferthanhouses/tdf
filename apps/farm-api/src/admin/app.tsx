/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// The farm admin: runs, stops and opening ordering, and farm update emails. Served by admin.ts on its own port, in its own
// container on a private network with the Tailscale sidecar, so it's reachable only from the
// tailnet (see infra/platform/compose.yaml). There is no login: Tailscale is the access control.
import { Hono } from 'hono'
import type { Kysely } from 'kysely'
import type { Database } from '../database.js'
import { runRoutes } from '../runs/run.controller.js'
import { updateRoutes } from '../updates/update.controller.js'
import type { SquareSettings } from './config.js'
import { page, userOf } from './http.js'
import { MessagePage } from './views.js'

const CROSS_SITE = 'Forbidden: this form must be sent from the admin pages'

export interface AdminDeps {
	db: Kysely<Database>
	square: SquareSettings
	defaultDepositCents?: number
	// Injected by tests; defaults to the Square API with the configured token.
	listCatalog?: (types: string[]) => Promise<unknown[]>
	now?: () => Date
	// The farm website, for farm updates' preview (the logo)
	siteUrl?: string | null
}

export function createAdminApp({ now = () => new Date(), siteUrl = null, ...deps }: AdminDeps) {
	const app = new Hono()

	// Forms only post from these pages. Without this, any site Joe visits while on the tailnet
	// could submit a form to the admin (CSRF). Browsers mark the request's source in
	// Sec-Fetch-Site, which no proxy rewrites; without it, the Origin must match the host, whether
	// Tailscale serve passes the original Host through or sets X-Forwarded-Host.
	app.use(async (c, next) => {
		if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
			const fetchSite = c.req.header('sec-fetch-site')
			let sameSite = fetchSite === 'same-origin'
			if (!fetchSite) {
				try {
					const originHost = new URL(c.req.header('origin') ?? '').host
					sameSite = [c.req.header('host'), c.req.header('x-forwarded-host')].includes(originHost)
				} catch {}
			}
			if (!sameSite) return c.text(CROSS_SITE, 403)
			console.log(`admin: ${userOf(c) ?? 'unknown user'} ${c.req.method} ${c.req.path}`)
		}
		return next()
	})

	app.get('/', c => c.redirect('/runs'))
	app.route('/', runRoutes({ ...deps, now }))
	app.route('/', updateRoutes({ db: deps.db, siteUrl, now }))

	app.onError((err, c) => {
		console.error(err)
		const body = <MessagePage heading="Something went wrong" message={err.message} back="/runs" />
		return page(c, 'Error', body, 502)
	})

	return app
}
