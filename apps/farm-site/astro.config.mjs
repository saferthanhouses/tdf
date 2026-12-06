// @ts-check
import { defineConfig } from "astro/config";
import node from "@astrojs/node";

// https://docs.astro.build/en/reference/configuration-reference/
export default defineConfig({
  // Set this to your real domain before deploying (used for canonical URLs / sitemap).
  site: "https://example.com",
  // Pages are built to static HTML, except those with `export const prerender = false` (/order),
  // which the Node server renders per request. The server serves the static pages too.
	output: "static",
	adapter: node({ mode: "standalone" }),
	server: {
		allowedHosts: ['manly-fructose-cultivate.ngrok-free.dev']
	},
	// In production Caddy sends /api to apps/farm-api; in dev, run it with `npm run farm:api`.
	vite: {
		server: {
			proxy: { "/api": "http://localhost:3002" },
		},
	},
});
