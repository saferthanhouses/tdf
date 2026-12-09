/** @jsxRuntime automatic @jsxImportSource hono/jsx */
// Hono JSX, set here as well as in tsconfig: tsx reads the tsconfig in the working directory, so
// in the container (run from /app) the tsconfig setting alone is missed.
// What every admin route uses to answer: a page in the layout, or a redirect with a message.
import type { Context } from 'hono'
import type { Child } from 'hono/jsx'
import { Layout, MessagePage } from './views.js'

// Tailscale serve adds the tailnet user's login; shown in the header and the log.
export const userOf = (c: Context) => c.req.header('tailscale-user-login')

// error: a problem to show with the page, e.g. a form sent back to fix (else ?error=)
export function page(
	c: Context,
	title: string,
	body: Child,
	status: 200 | 404 | 422 | 502 = 200,
	formError?: string,
) {
	const notice = c.req.query('notice')
	const error = formError ?? c.req.query('error')
	return c.html(
		<Layout title={title} user={userOf(c)} notice={notice} error={error}>
			{body}
		</Layout>,
		status,
	)
}

export const notFound = (c: Context, heading: string) =>
	page(c, 'Not found', <MessagePage heading={heading} message="" back="/runs" />, 404)

// After a POST: back to a page, with a notice or an error to show.
export function back(c: Context, path: string, message: { notice?: string; error?: string } = {}) {
	const query = new URLSearchParams(message as Record<string, string>).toString()
	return c.redirect(query ? `${path}?${query}` : path, 303)
}

// A posted form, as strings
export const form = async (c: Context) => (await c.req.parseBody()) as Record<string, string>
