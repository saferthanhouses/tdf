# Farm site

Static farm website built with [Astro](https://astro.build). Pages are Markdown, the theme is a single CSS file of tokens, and interactivity can be added component-by-component.

## Run it

```sh
npm install
npm run dev      # http://localhost:4321
npm run build    # static site in dist/
npm run check    # type-check .astro/.ts files
```

Requires Node 22+.

## Where things live

| To change…                    | Edit                                   |
| ----------------------------- | -------------------------------------- |
| Farm name, email, nav links   | `src/site.config.ts`                   |
| Colors, fonts, spacing        | `src/styles/theme.css` (fonts link in `src/layouts/BaseLayout.astro`) |
| Homepage                      | `src/pages/index.astro`                |
| Simple pages (About, FAQ…)    | `src/content/pages/*.md`               |
| Products                      | `src/content/products/*.md`            |
| Market schedule               | `src/data/markets.json`                |
| Photos                        | `public/images/` → reference as `/images/name.jpg` |

### Add a new page

1. Create `src/content/pages/faq.md`:
   ```md
   ---
   title: FAQ
   lede: Answers to common questions.
   ---
   ## Do you ship?
   Not yet — find us at market.
   ```
2. It's live at `/faq`. Add `{ label: "FAQ", href: "/faq" }` to `nav` in `src/site.config.ts` if it belongs in the header.

For a page that needs custom layout, create `src/pages/whatever.astro` instead.

Copy any file in `src/content/products/`, rename it (the filename becomes the URL, e.g. `/products/lamb-shanks`), and edit the frontmatter. Fields are validated by `src/content.config.ts` — a typo in `category` fails the build with a clear message. Set `featured: true` to show it on the homepage (first three by `order`).

## Email signups

`src/components/EmailSignup.astro` is the "Get farm updates" form on the homepage; drop it into any page. It posts to `/api/subscribe`, served by `apps/farm-api` (stored in the `farm` Postgres database). In production Caddy routes `/api/*` on the site's domain to it; in dev, Astro proxies `/api` to `localhost:3002`. To run both locally, from the repo root:

```sh
docker exec postgres_db createdb -U myuser farm   # once: the dev Postgres from infra/compose.yaml
npm run farm:db:migrate
npm run farm:api       # http://localhost:3002
npm run farm:site      # http://localhost:4321
```

To see who has signed up: `SELECT email, created_at FROM subscriber WHERE unsubscribed_at IS NULL ORDER BY created_at` (on the Droplet, connect as `farm_readonly`).

### Unsubscribing

Every email we send must let people unsubscribe. Use each subscriber's `unsubscribe_token`:

- **In the email body**, link to `https://<farm site>/unsubscribe?token=<unsubscribe_token>`. That page (`src/pages/unsubscribe.astro`) has an "Unsubscribe me" button; nothing happens until it's pressed, because email scanners open every link.
- **In the email headers**, so Gmail and Apple Mail show their own Unsubscribe button:
  ```
  List-Unsubscribe: <https://<farm site>/api/unsubscribe?token=<unsubscribe_token>>
  List-Unsubscribe-Post: List-Unsubscribe=One-Click
  ```

Both end up at `POST /api/unsubscribe`, which sets `unsubscribed_at`. The row is kept so we never email them again by mistake; signing up again clears it.

## Online order menu

`/order` lists what can be pre-ordered. It's built from `src/data/menu.json`, which `npm run menu:pull` writes from the Square catalog. Square is the source of truth for names, descriptions, prices, variations and photos; `menu.json` is a build artifact and is gitignored. Without it, `/order` says the menu isn't available. The full spec is `online-ordering-menu-spec.md` at the repo root.

**What's on the menu** is set in the Square Dashboard, on each item's Edit Item page, with two custom attributes:

- **Available to order online** (`online_orderable`): tick it on an item, or on a single variation. A variation's setting wins over the item's.
- **Max per online order** (`max_qty`): the most one order can contain. Blank means no limit; 0 hides it.

Only items at `SQUARE_LOCATION_ID` with a fixed price are listed. Changes show up at the next pull and rebuild.

**Setup, once** (from the repo root, with the `SQUARE_*` settings from `.env.dev.example` in `.env.dev`):

```sh
npm run farm:square:setup   # creates the two attributes; needs an ITEMS_WRITE token. Prints their IDs:
                            # put them in .env.dev as SQUARE_ATTR_ORDERABLE_ID / SQUARE_ATTR_MAXQTY_ID
npm run farm:menu:pull      # writes src/data/menu.json (an ITEMS_READ token is enough)
npm run farm:site           # then open /order
```

If a pull fails (a bad token, Square down, a response it can't read), it exits non-zero and leaves the existing `menu.json` as it was. An empty menu is allowed, with a warning. Tests: `npm test -w farm-site`.

**In production** the Droplet pulls and rebuilds the site every morning, and on demand with `sudo /opt/platform/repo/infra/platform/farm-menu-rebuild.sh`. So after ticking or unticking an item in Square, it's on the site by the next morning, or straight away if you run that. Details: "Farm site online menu" in `infra/platform/README.md`.

## Adding interactivity

Three levels, use the lightest that works:

1. **Plain `<script>` in a component** — Astro bundles it. See `MarketSchedule.astro` (highlights the next market day) and `Header.astro` (mobile menu).
2. **Framework islands** — `npx astro add react`, then use a component with a hydration directive, e.g. `<OrderForm client:visible />`. Only that component ships JS.
3. **Server routes** — `npx astro add netlify` (or `cloudflare`, `vercel`, `node`). Then add `src/pages/api/*.ts` endpoints, or mark individual pages `export const prerender = false`. The rest stays static.

## Deploy

Push to GitHub, then connect the repo in Netlify, Cloudflare Pages or Vercel — all detect Astro automatically (build: `npm run build`, output: `dist`). Free tiers are plenty for a farm site. Set `site` in `astro.config.mjs` to your domain.
