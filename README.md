# Supercargo

An embedded Shopify app for merchants who buy stock from suppliers. It reads Shopify's native purchase orders
and stock levels and helps with three jobs:

- **Invoice check:** upload a supplier invoice, compare it line by line with what was ordered and what was
  actually received, review the differences, and approve the unit-cost update.
- **Supplier dispatch:** email a purchase order to the supplier, who confirms it and gives an ETA on a
  one-time page with no login.
- **Reorder suggestions:** what to order from each supplier, from sales velocity, stock on hand, stock on
  order, lead time and pack size.

**Status:** early development. See [`docs/roadmap.md`](docs/roadmap.md).

## Stack
- [Shopify app template](https://github.com/Shopify/shopify-app-template-react-router): React Router 7, embedded
  in the Shopify admin through App Bridge, Polaris web components
- TypeScript, Node.js, Prisma (SQLite in development)
- Shopify Admin GraphQL API (2026-10)
- Claude API for reading invoice documents into a typed schema; everything after that is deterministic code
- Tests: Node's built-in test runner (`node:test`)

## Design
[`docs/architecture.md`](docs/architecture.md) covers the components, the data model and the main flows.
Decisions are recorded in [`docs/decisions/`](docs/decisions/).

Principles:
- The AI step only extracts data. Matching, flags and arithmetic are plain code with tests.
- Read-only by default. The single write to Shopify (an item's unit cost) happens only after the merchant approves.
- Every table is scoped by shop.

## Development
Requirements: Node.js 22.12+ (see `.nvmrc`), a Shopify Partner account and a development store.

```bash
npm ci
npm run config:link   # link to your app in the Partner Dashboard (first time only)
npm run dev           # runs on your development store through the Shopify CLI
npm run check         # typecheck, lint, tests
npm run build
```

Checking the app by hand on a development store: [`docs/testing/dev-store.md`](docs/testing/dev-store.md).

## Security
See [SECURITY.md](SECURITY.md).

## License
Code in this repository: all rights reserved, unless a license file is added later.
Parts derived from Shopify's app template are under the MIT license:
[`licenses/shopify-app-template-MIT.md`](licenses/shopify-app-template-MIT.md).
