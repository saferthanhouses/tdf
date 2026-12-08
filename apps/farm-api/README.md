# farm-api

The farm website's backend. It owns the `farm` Postgres database and runs as two containers from one image:

| Process | Entry | Reachable from | What it does |
|---|---|---|---|
| **farm-api** | `index.ts`, port 3002 | the internet, as `<farm site>/api/*` through Caddy | email signups and unsubscribes; customer ordering (`src/orders`: controller → service → repository, with DTOs and a mapper) |
| **farm-admin** | `admin.ts`, port 3003 | **your tailnet only**: `https://farm-admin.<tailnet>.ts.net` | delivery runs, stops, opening ordering |

Online ordering follows `online-ordering-menu-spec.md` (repo root).

## The admin

The admin has no login: Tailscale is the access control. The `farm-admin` container isn't on the public network, so Caddy can't reach it at all. Only the `ts-farm` sidecar can, and it serves it to devices on your tailnet. Form posts must come from the admin's own pages (a CSRF check), and each change is logged with your Tailscale login.

- **Runs:** create a draft run (name, order deadline, deposit), then add and order its stops (name, address, optional instructions for customers, pickup window). Times are entered and shown in New York time.
- **Editing a run:** a draft or open run's name, order deadline and stops can change; open runs show changes on `/order` straight away. Customers who have ordered aren't told, but their reminder has the current details. The deposit is locked from the first order (customers paid it), a stop someone ordered for can't be deleted, an open run's deadline stays in the future, and ordering must close before any pickup starts. Once ordering closes, only a stop's details (name, address, instructions, pickup window) can change; a done run is fixed.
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

## Order emails (`src/notifications`)

All sent through Resend, from an outbox. Confirming an order queues its confirmation in `order_messages` in the same transaction, so a paid order is never left without it, and a slow email provider never fails an order. farm-api sends what's owed every minute, and straight after each order:

| Email | To | When |
|---|---|---|
| **confirmation** | the customer | when the deposit is paid, with a `.ics` for the pickup window |
| **reminder** | the customer | 9am New York time the day before pickup (orders placed before then) |
| **daily summary** | the farm's orders address (`OWNER_EMAIL`) | 9pm New York time, for the 24 hours since 9pm the day before, when there was activity |
| **pick list** | the farm's orders address | when a run closes (see below) |
| **no open run** | the farm's orders address | when a run closes and no other is taking orders, unless one opens before it's sent |

- **The daily summary** (`daily_summaries`, one row per day), for each run with activity that day:
  - the new orders: number, customer, stop, items and estimated total
  - payments that didn't go through
  - the run so far: orders, deposits and estimated total, orders per stop, and the items to prepare

  A day with no activity is recorded as skipped and nothing is sent. If farm-api was down at 9pm, the summary goes out when it's back, up to the next evening. The totals count orders up to 9pm, so a retried summary is the same email.
- **Retries:** after 1 minute, then doubling up to 6 hours, 12 attempts in all. An email the provider refuses outright (an invalid address) is `failed` straight away. Each send carries an idempotency key, so a retry can't send twice.
- **Skipped**, not sent: email not set up, an order that's no longer confirmed, a reminder whose pickup has started, or a "no open run" warning once a run is open again.
- **Settings:** `RESEND_API_KEY`, `EMAIL_FROM` and `OWNER_EMAIL` (customers reply there to change or cancel); `farm_notifications` in `terraform.tfvars`. All three or none.

To set up email, add the farm's domain in Resend and the DNS records it gives you (SPF, DKIM), then create an API key with sending access.

## Closing runs (`src/runs`)

farm-api checks every minute for open runs past their order deadline and closes them (`closed`, with `closed_at`). The order page stops showing a closed run, and placing an order checks the run is still open under its lock, so nothing slips in after the deadline. In the same transaction it queues the owner's emails in `run_messages`: the run's **pick list**, and a **no open run** warning if no other run is taking orders, so `/order` doesn't sit empty unnoticed.

To stop orders early, use **Close ordering now** on the run's admin page: it does the same, and the emails go out within a minute. A closed run can't be reopened.

The pick list is also a printable admin page (**Pick list** on the run page, `/runs/:id/pick-list`): totals per item to bring, then each stop's confirmed orders with number, customer, phone, items, estimated total, deposit paid and the balance to collect.

## Sold-out sync (`src/sold-out`)

The menu is frozen when a run opens, except for sold-out. farm-api copies Square's sold-out toggle on the **Online orders** location into each open run's menu every 10 minutes, and straight away when Square's webhook says the catalog changed. Placing an order still checks Square live, so a just-sold-out item is refused even before the menu catches up. Orders already placed aren't touched.

The webhook is optional (`SQUARE_WEBHOOK_SIGNATURE_KEY` and `SQUARE_WEBHOOK_URL`, or `webhook_signature_key` and `webhook_url` in `farm_square`). To set it up, in the Square Developer Dashboard add a webhook subscription for `catalog.version.updated` with the URL `https://<farm domain>/api/square/webhook`, then copy its signature key. The URL setting must match the subscription exactly: Square signs it with the body, and unsigned or wrongly signed calls are refused.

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
