# Testing on a development store

Unit tests cover the logic in `app/lib/`. They can't show that the app installs, that pages render inside the
Shopify admin, that Polaris form fields submit, or that Shopify's live responses have the shape the queries
expect. Those are checked by hand on a development store, following this guide.

The checks themselves are issues with the `store-test` label. Each one lists what to do and what the correct
result is. This guide covers what they share: starting the app, the test data, where to look when something
fails, and how to report.

## What is already checked without a store
- `npm run check` and `npm run build`.
- The migrations in `prisma/migrations` produce the schema in `prisma/schema.prisma`.
- The built server starts; `/` and `/auth/login` answer 200.
- Each webhook route answers 400 to a request without a signature and 401 to one with a wrong signature.

Not checked anywhere yet: everything behind sign-in.

## Start the app
Requirements: Node.js 22.12 or newer, a Shopify Partner account with access to the app, and a development store.

```bash
npm ci
npm run dev
```

- The first run asks you to log in to Shopify in the browser and to pick the development store. `shopify.app.toml`
  is already linked to the app, so `npm run config:link` is only needed if the CLI asks for it.
- The CLI applies the database migrations, starts a tunnel and prints a preview link. Open it (or press `p`) and
  install the app when Shopify asks.
- Keep the terminal visible. It is the server log, and the checks refer to lines in it.
- The CLI sets `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL` and `SCOPES` itself. No `.env` file is
  needed.
- The install screen should ask for read access only (products, inventory, locations, purchase orders, transfers,
  shipments). Stop and report if it asks for anything it can write.

To start again from an empty app database, stop the CLI and delete `prisma/dev.sqlite`. The next `npm run dev`
recreates it.

## Test data
All of it is made up. Don't copy real supplier names, prices or documents into the store.

### Products
Import [`sample-products.csv`](sample-products.csv) under Products → Import. It adds ten products with tracked
inventory, nine active and one draft. Their vendor names are chosen to exercise the name matching:

| Vendor in the file | Used by | Tests |
|---|---|---|
| `Northwind Paper Co.` | 2 products | grouped with the next row |
| `northwind paper` | 1 product | case and a trailing "Co." are ignored |
| `Harbor & Vine` | 1 product | grouped with the next row |
| `Harbor and Vine Ltd` | 1 product | "&" equals "and"; a trailing "Ltd" is ignored |
| `The Brass Lantern` | 1 draft product | whether Shopify lists the vendor of a draft product (not known yet) |
| `Çınar Tekstil` | 1 product | non-ASCII letters are kept |
| `Alder Goods` | 1 product | becomes ambiguous once two similar suppliers are saved |
| `Kestrel Supply` | 1 product | grouped with a purchase order's supplier name |
| (empty) | 1 product | a product without a vendor adds no name |

The file has not been through a real import yet. If Shopify rejects it, note the message in the report and create
the products by hand: only the title, the vendor and "Track quantity" matter.

### Purchase orders
Create these in the Shopify admin under Products → Purchase orders. Button names in the admin may differ slightly
from the ones used here.

| | Supplier | Lines | State to reach |
|---|---|---|---|
| **A** | `Kestrel Supply Inc.` | Packing Tape × 10, Jute Twine Roll × 6 | Ordered. Receive inventory: Packing Tape 10 accepted; Jute Twine Roll 3 accepted and 1 rejected, the other 2 left unreceived |
| **B** | `Northwind Paper Co.` | Kraft Mailer Box Small × 20 | Left as a draft |
| **C** | `Harbor & Vine` | Glass Jar 250 ml × 12 | Ordered, nothing received |

If the admin does not let you reject a unit, accept 3 of the 6 instead and note it in the report; the expected
numbers in the checks then change by that one unit.

Purchase orders that already exist in the store are fine. They appear on the page as well and are worth comparing
with what the admin shows.

## When something fails
Look in this order:

1. **The server log** (the `npm run dev` terminal).
   - `[shopify] could not read <what>: <ErrorType>: <message>` is written whenever a page shows a "couldn't be
     loaded" message. It names the query and Shopify's reason. `ShopifyAccessError` means a missing scope,
     `ShopifyGraphqlError` means Shopify rejected the query (the codes say why), and `ShopifyResponseError`
     means the response did not have the expected shape.
   - A stack trace is an unexpected error: a bug, not a Shopify refusal.
   - Each webhook writes one line with the topic, the shop, the webhook id and the outcome.
2. **The browser console** of the app's frame (developer tools → Console), for errors while rendering or
   submitting a form.
3. **The app database**: `npx prisma studio` opens it in the browser. `Supplier`, `SupplierAlias` and
   `AuditEntry` show what a form really saved. Every write has an audit row.
4. **The query itself**: the CLI can open GraphiQL for the installed app (the key is shown in its footer). Paste
   the query from the matching file in `app/lib/shopify/` to see Shopify's raw answer.

## Reporting
For each check, tick the box in its issue when the result matches. When it doesn't, add a comment with:

- what you did, what you expected, what you saw;
- the matching log line or console error, as text;
- a screenshot if the problem is visual.

Never paste the API secret, an access token or a session token, in an issue or anywhere else. Log lines written
by this app do not contain them, but the CLI's verbose output and the browser's network tab do.

A confirmed defect gets its own issue with the `bug` label, linked from the check that found it.
