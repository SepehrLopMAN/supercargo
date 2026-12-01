# Supercargo

An embedded Shopify app for small merchants who buy stock from suppliers. It works from Shopify's native
purchase orders and stock levels and covers the two jobs that usually live in a spreadsheet:

- **Checking supplier invoices.** Upload the invoice, compare every line with what was ordered and what was
  actually received, decide on each difference, approve, and write the accepted prices back to Shopify as unit
  costs.
- **Deciding what to reorder.** Suggested quantities per supplier from sales, stock, stock already on order,
  lead time and pack size, exported as a purchase order CSV.

Built with React Router 7, TypeScript, Prisma and the Shopify Admin GraphQL API. 586 automated tests.

## What it does

| Page | What the merchant gets |
|---|---|
| **Home** | A "needs attention" list: suppliers without an email, purchase orders not fully received, invoices waiting for a step |
| **Purchase orders** | Every order with ordered vs received per line. Received quantities are derived from transfer shipments, because Shopify keeps them there rather than on the order |
| **Suppliers** | Built from product vendors and purchase order supplier names, with other spellings matched to one supplier. The merchant adds email, lead time, supplier SKUs and pack sizes |
| **Invoices** | Upload a CSV, XLSX, PDF or photo. The reader fills in the fields, the merchant corrects what it got wrong, and the match engine flags every difference: wrong price, more billed than received, not on the order, totals that don't add up. Each difference is accepted or disputed, then the invoice is approved |
| **Invoice approval** | A ready-to-send dispute message for the supplier, and a confirmation screen that shows each unit-cost change against Shopify's current cost before anything is written |
| **Reorder** | Suggestions per item with the numbers behind them ("sold 14 in 30 days, 6 on order"), editable quantities, and a purchase order CSV per supplier |

Every list can be downloaded as CSV, so the app works alongside the merchant's spreadsheet rather than
replacing it.

## How the invoice reader works

Invoices are read inside the app, with no outside service and no API key:

1. **CSV and XLSX:** the header row is found by common column names, with decimal commas, thousands separators
   and text cells handled.
2. **PDF with a text layer:** pdf.js gives every word with its position; rows and columns are rebuilt from the
   layout, including descriptions that wrap onto a second line.
3. **Scans and photos:** Tesseract OCR (WebAssembly, language data bundled as an npm package), then the same
   layout step.
4. **Anything else:** manual entry. Values the reader is unsure of are marked for the merchant to check.

An accuracy harness runs the reader over 15 synthetic invoices with known answers and fails CI if the result
drops below the committed baseline. Current baseline: 391 of 438 fields correct. Clean CSV, XLSX, PDF and
photo inputs are read completely; a low-resolution PNG and a tilted scan are the weak cases
([details](docs/testing/invoice-accuracy.md)).

## Design

```mermaid
flowchart LR
  Admin["Shopify admin<br/>(embedded pages)"] -->|session token| Routes
  subgraph App["App server (Node)"]
    Routes["Routes<br/>authenticate, load, render"] --> Lib["app/lib<br/>plain, tested logic"]
    Lib --> Reader["Invoice reader<br/>CSV/XLSX, PDF, OCR"]
    Lib --> DB[("Prisma<br/>SQLite in dev")]
  end
  Lib -->|GraphQL| Shopify["Shopify Admin API<br/>products, inventory, purchase orders, shipments"]
  Shopify -->|webhooks, HMAC| App
```

- **Business logic is plain functions** in `app/lib/` with tests next to them. Routes only authenticate, load
  and render.
- **Money is never a float.** Amounts are decimal strings and the arithmetic is fixed-point
  (`app/lib/decimal.ts`).
- **Every table is scoped by shop**, and every query filters by it, with a test per table.
- **Least privilege.** The app reads products, inventory and purchase orders. Its only write is an item's unit
  cost, after approval on a screen that shows each change, and every write goes to an audit log.
- **No customer data.** Reorder reads sales from a report the merchant exports, so the app needs no access to
  orders ([decision 0004](docs/decisions/0004-reorder-sales-from-a-file.md)).
- **Privacy by default.** Invoice files are deleted 30 days after approval; uninstalling and Shopify's
  compliance webhooks remove the shop's data.

More detail: [architecture](docs/architecture.md), [decision records](docs/decisions/),
[roadmap](docs/roadmap.md).

## Running it

Requirements: Node.js 22.13+ (see `.nvmrc`), a free Shopify Partner account and a development store.

```bash
npm ci
npm run config:link   # link to your own app in the Partner Dashboard (first time only)
npm run dev           # runs on your development store through the Shopify CLI
```

The CLI sets the Shopify keys itself; no `.env` file or other key is needed.
[`docs/testing/dev-store.md`](docs/testing/dev-store.md) walks through every page by hand with sample products
([`sample-products.csv`](docs/testing/sample-products.csv)).

```bash
npm run check             # typecheck, lint and all tests
npm run build
npm run invoice:accuracy  # the reader's accuracy report
```

CI runs the same checks plus a secret scan of the full history and an audit of production dependencies.

## Status

The MVP is complete: invoice check end to end, reorder suggestions and CSV export everywhere. It runs on a
development store and is not listed on the Shopify App Store; hosting, billing and the listing requirements are
not part of this project. Ideas not built are listed at the end of the [roadmap](docs/roadmap.md).

## License

Code in this repository: all rights reserved. Parts derived from Shopify's app template are under the MIT
license: [`licenses/shopify-app-template-MIT.md`](licenses/shopify-app-template-MIT.md).
