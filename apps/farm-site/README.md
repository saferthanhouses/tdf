# Farm site

Farm website built with [Astro](https://astro.build). Pages are Markdown, the theme is a single CSS file of tokens, and interactivity can be added component-by-component. Every page is built to static HTML except `/order`, which Astro's Node server renders per request.

## Run it

```sh
npm install
npm run dev      # http://localhost:4321
npm run build    # dist/client (static pages) and dist/server (node dist/server/entry.mjs)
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

Online pre-orders for delivery runs (spec: `online-ordering-menu-spec.md` at the repo root). Runs, stops and each run's menu live in the `farm` database and are managed in the farm admin (`apps/farm-api`, see its README), which is reachable only over Tailscale.

`/order` (`src/pages/order.astro`) is rendered per request from farm-api's `GET /api/order-menu`, at `FARM_API_URL`. It shows the earliest open run whose deadline hasn't passed. The page's script takes the customer through four steps: pickup and items, details, review, confirmation. It then posts to `POST /api/orders`, which checks everything again on the server.

Ordering is **off** unless farm-api has `ONLINE_ORDERING_ENABLED=true`. While it's off, `/order` says the next ordering window opens soon and shows the email signup.

The review step takes the deposit with **Square's card form** (Web Payments SDK). The card is typed into Square's form and turned into a one-time token; the card itself never reaches our servers. In sandbox, use Square's test card `4111 1111 1111 1111` with CVV `111`, any future expiry and ZIP `12345`.

To try it locally (from the repo root), add `ONLINE_ORDERING_ENABLED=true` and the `SQUARE_*` settings to `.env.dev`. Then open a run in the admin and run:

```sh
npm run farm:api       # http://localhost:3002
npm run farm:site      # http://localhost:4321/order (proxies /api to farm-api)
```

## Adding interactivity

Three levels, use the lightest that works:

1. **Plain `<script>` in a component** — Astro bundles it. See `MarketSchedule.astro` (highlights the next market day) and `Header.astro` (mobile menu).
2. **Framework islands** — `npx astro add react`, then use a component with a hydration directive, e.g. `<OrderForm client:visible />`. Only that component ships JS.
3. **Server routes** — `npx astro add netlify` (or `cloudflare`, `vercel`, `node`). Then add `src/pages/api/*.ts` endpoints, or mark individual pages `export const prerender = false`. The rest stays static.

## Deploy

The site runs on the platform Droplet as the `farm-site` container: this directory's `Dockerfile`, running Astro's Node server on port 4321, behind the edge Caddy. Caddy sends `/api/*` to farm-api and everything else here. Merge to `main` and run the platform's `deploy.sh` (see `infra/platform/README.md`). Set `site` in `astro.config.mjs` to your domain.
