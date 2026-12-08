// The farm admin server. Runs as its own container (farm-admin in infra/platform/compose.yaml) on a
// private network with a Tailscale sidecar, never on the public network: only the tailnet reaches it.
import { serve } from '@hono/node-server'
import { createAdminApp } from './src/admin/app.js'
import { loadAdminConfig } from './src/admin/config.js'
import { db } from './src/db.js'

const config = loadAdminConfig()
const app = createAdminApp({
	db,
	square: config.square,
	defaultDepositCents: config.defaultDepositCents,
	siteUrl: config.siteUrl,
})

serve({ fetch: app.fetch, port: config.port }, info => {
	console.log(`farm admin listening on http://localhost:${info.port}`)
	if (!config.square.ok)
		console.log(
			`Square not set up (missing ${config.square.missing.join(', ')}): Open ordering will say so`,
		)
})
