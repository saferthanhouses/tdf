# farm-api

The farm website's backend. It owns the `farm` Postgres database and runs as two containers from one image:

| Process | Entry | Reachable from | What it does |
|---|---|---|---|
| **farm-api** | `index.ts`, port 3002 | the internet, as `<farm site>/api/*` through Caddy | email signups and unsubscribes; customer ordering comes later |
| **farm-admin** | `admin.ts`, port 3003 | **your tailnet only**: `https://farm-admin.<tailnet>.ts.net` | delivery runs, stops, opening ordering |

Online ordering follows `online-ordering-menu-spec.md` (repo root).

## The admin

The admin has no login: Tailscale is the access control. The `farm-admin` container isn't on the public network, so Caddy can't reach it at all. Only the `ts-farm` sidecar can, and it serves it to devices on your tailnet. Form posts must come from the admin's own pages (a CSRF check), and each change is logged with your Tailscale login.

- **Runs:** create a draft run (name, order deadline, deposit), then add and order its stops (name, address, pickup window). Times are entered and shown in New York time. Only drafts can be edited.
- **Open ordering:** pulls the catalog from Square and previews the menu. It also lists the variations marked "Available to order online" that were left out, and why (no average weight for a per-lb item, not at the Online orders location, variable pricing…). Confirming writes the menu into the run and opens it. If Square changed since the preview, it shows you the preview again.
- **Refresh the menu:** the same, for an open run with no orders yet. From the first order the menu is frozen.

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
