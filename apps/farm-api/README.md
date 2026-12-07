# farm-api

The farm website's backend. It owns the `farm` Postgres database and runs as two containers from one image:

| Process | Entry | Reachable from | What it does |
|---|---|---|---|
| **farm-api** | `index.ts`, port 3002 | the internet, as `<farm site>/api/*` through Caddy | email signups and unsubscribes; customer ordering (`src/orders`: controller → service → repository, with DTOs and a mapper) |
| **farm-admin** | `admin.ts`, port 3003 | **your tailnet only**: `https://farm-admin.<tailnet>.ts.net` | delivery runs, stops, opening ordering |

Online ordering follows `online-ordering-menu-spec.md` (repo root).

## The admin

The admin has no login: Tailscale is the access control. The `farm-admin` container isn't on the public network, so Caddy can't reach it at all. Only the `ts-farm` sidecar can, and it serves it to devices on your tailnet. Form posts must come from the admin's own pages (a CSRF check), and each change is logged with your Tailscale login.

- **Runs:** create a draft run (name, order deadline, deposit), then add and order its stops (name, address, pickup window). Times are entered and shown in New York time. Only drafts can be edited.
- **Open ordering:** pulls the catalog from Square and previews the menu. It also lists the variations marked "Available to order online" that were left out, and why (no average weight for a per-lb item, not at the Online orders location, variable pricing…). Confirming writes the menu into the run and opens it. If Square changed since the preview, it shows you the preview again.
- **Refresh the menu:** the same, for an open run with no orders yet. From the first order the menu is frozen.
- **Orders:** each open run's confirmed orders, by stop in route order: order number, when it was placed, the customer's name, phone and email (as links), what they ordered, the estimated total, deposit and balance, and whether each message went out (a failed one says why). Totals at the top. Payments that didn't go through are listed separately, for "my payment didn't work" questions. Prints without the messages column.

## Customer ordering

Off unless `ONLINE_ORDERING_ENABLED=true` (`farm_online_ordering` in `terraform.tfvars`). Turn it on once Square is set up (token, Online orders location, application ID) and a test order has gone through.

- **`GET /api/order-menu`:** the earliest open run whose deadline hasn't passed, with its stops and menu, plus display text (New York dates, per-lb estimates). Returns `{ enabled: false }` while ordering is off.
- **`POST /api/orders`** `{ runId, stopId, lines: [{ variationId, qty }], name, email, phone, idempotencyKey }`. Everything is checked against server data, because the page may be stale:
  - the run is open and the deadline hasn't passed, checked at submit
  - the stop is on the run
  - each item is on the run's menu and not sold out, including a **live check with Square** at the Online orders location, which also marks the item sold out in the menu
  - each quantity is between 1 and the item's max
  - the estimate is at least the deposit

  It returns 201 with the order and its 6-character order number. A refusal is 409 (the run or menu changed), 422 (fix the input) or 503 (try again), with `error`, `code`, and the affected `variationIds` where there are any. The same `idempotencyKey` always returns the same order, even when sent twice at once.
- **The deposit:** after the checks, the order is saved as `pending` and the run's deposit is charged with Square's `CreatePayment` at the Online orders location. The order's ID is the payment's idempotency key and `reference_id`. The outcomes:
  - **paid:** `confirmed`, with the payment ID
  - **card declined:** `failed`, and a 402 with a message the customer can act on, e.g. CVV or ZIP. Their next try is a new attempt.
  - **no answer from Square:** left `pending`, with a 503. Retrying the same attempt charges the same order again, so Square returns the first payment instead of charging twice.
- Orders need Square: a token with ITEMS_READ and PAYMENTS_WRITE, the Online orders location, and `SQUARE_APPLICATION_ID` for the card form. With ordering on but any of these missing, orders are refused.

## Order messages (`src/notifications`)

Confirming an order queues its messages in `order_messages` in the same transaction, so a paid order is never left without them, and a slow email provider never fails an order. farm-api sends what's owed every minute, and straight after each order:

| Message | To | When | Through |
|---|---|---|---|
| **confirmation** | the customer | when the deposit is paid | Resend email, with a `.ics` for the pickup window |
| **reminder** | the customer | 9am New York time the day before pickup (orders placed before then) | Resend email |
| **owner_alert** | you | when the deposit is paid | ntfy push: order number, stop, item count, estimated total (no customer details) |

- **Retries:** after 1 minute, then doubling up to 6 hours, 12 attempts in all. A message the provider refuses outright (an invalid address) is `failed` straight away. Each Resend send carries an idempotency key, so a retry can't send twice.
- **Skipped**, not sent: a channel that isn't set up, an order that's no longer confirmed, or a reminder whose pickup has started.
- **Settings:** `RESEND_API_KEY`, `EMAIL_FROM`, `OWNER_EMAIL` (Reply-To: customers reply to change or cancel), `NTFY_URL` and optional `NTFY_TOKEN`; `farm_notifications` in `terraform.tfvars`. Each channel is optional.

To set up email, add the farm's domain in Resend and the DNS records it gives you (SPF, DKIM), then create an API key with sending access. For pushes, install the ntfy app and subscribe to a long, random topic name on ntfy.sh; anyone who knows the name can read it.

## Square setup

1. In Square, create a location called **Online orders**. Don't turn on inventory tracking there.
2. From the repo root, with `SQUARE_ACCESS_TOKEN` (ITEMS_WRITE) and `SQUARE_ENV` in `.env.dev`:
   ```sh
   npm run farm:square:setup
   ```
   This creates three attributes on items and variations, editable on each item's Edit Item page in the Dashboard:
   - **Available to order online** (`online_orderable`)
   - **Max per online order** (`max_qty`): blank is no limit, 0 hides it
   - **Avg weight (lb) for online estimate** (`avg_weight_lb`): only for items priced by the pound (a Square measurement unit of pounds)

   It prints their IDs. Running it again changes nothing.
3. Put the IDs, the Online orders location ID and the token in `.env.dev`, and for the Droplet in `farm_square` in `terraform.tfvars`.

## Run it locally

From the repo root (the dev Postgres from `infra/compose.yaml` must be running):

```sh
npm run farm:db:migrate
npm run farm:admin      # http://localhost:3003
npm run farm:api        # http://localhost:3002
```

## Tests

```sh
npm test -w farm-api    # unit tests: snapshot rules, Square client, times, admin settings and CSRF
npm run farm:test:db    # from the repo root: run rules and the admin over HTTP, on a throwaway database
```
