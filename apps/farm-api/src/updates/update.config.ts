// Settings for farm update emails. SITE_URL is the farm website (https://…, no trailing slash):
// the emails link to its unsubscribe page and load the logo from it. Without it, updates aren't
// sent (they wait, scheduled) and the admin's preview shows no logo. Empty means unset.

export type UpdateSettings = { siteUrl: string } | { missing: string[] }

export function loadUpdateConfig(env: NodeJS.ProcessEnv = process.env): UpdateSettings {
	const siteUrl = env.SITE_URL?.trim().replace(/\/+$/, '')
	if (!siteUrl) return { missing: ['SITE_URL'] }
	if (!/^https?:\/\/[^\s/]+$/.test(siteUrl)) {
		throw new Error('SITE_URL must be the site address, e.g. https://thistledownfarm.org')
	}
	return { siteUrl }
}
