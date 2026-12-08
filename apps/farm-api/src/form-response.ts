// For the site's plain HTML forms (signup, unsubscribe, contact). Browsers without JavaScript post
// the form normally and land on a thank-you page. The site's script asks for JSON instead, to show
// the result in place.
import type { Context } from 'hono'

type FormStatus = 200 | 400 | 404 | 429 | 502 | 503

function wantsJson(c: Context) {
	return (c.req.header('accept') ?? '').includes('application/json')
}

export function respond(c: Context, status: FormStatus, message: string, redirectTo?: string) {
	if (wantsJson(c))
		return c.json(status === 200 ? { ok: true, message } : { error: message }, status)
	if (status === 200 && redirectTo) return c.redirect(redirectTo, 303)
	return c.text(message, status)
}

// A form post or a JSON body, as one object. Unreadable JSON is an empty object (so it fails
// validation, not the request).
export async function readBody(c: Context): Promise<Record<string, unknown>> {
	return (c.req.header('content-type') ?? '').includes('application/json')
		? await c.req.json().catch(() => ({}))
		: await c.req.parseBody()
}
