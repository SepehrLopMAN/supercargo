# Roadmap

Each item becomes one issue and one PR. Order matters: later milestones build on the shared core.

## M0 · Foundations
- Template, CI (typecheck, lint, tests, build, audit), Dependabot, protected `main`, security policy.

## M1 · Shared core
1. Data model and migrations: Shop, Supplier, SupplierItem, AuditEntry, with `shopId` scoping helpers and tests.
2. Compliance webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) and uninstall cleanup, with tests.
3. Typed Admin API access: GraphQL codegen for the queries we use; one module per Shopify resource.
4. Purchase orders page: list POs with ordered vs received per line (received state derived from shipments).
5. Suppliers page: built from the vendor field and PO supplier names; the merchant adds email, lead time, pack sizes.
6. Home: "needs attention" list (first version: suppliers missing an email, POs not fully received).

## M2 · Invoice check
1. `match()` engine: pairs invoice lines to PO lines, sets flags, checks totals. Pure function, heavily tested.
2. Upload: type and size limits, storage abstraction, retention rules.
3. Extraction behind an interface: a fake for tests and development; the Claude implementation once a key is configured.
4. Review screen: differences per line, a decision per flag, approve.
5. Approve: unit-cost update (adds the needed write scope), audit entry.
6. Accuracy harness: synthetic invoices with known answers; reports line accuracy and cost per invoice.

## M3 · Reorder
1. Suggestion logic with open, unshipped PO quantities counted as on order (tests for partial and full receipt).
2. Reorder page grouped by supplier, editable quantities, CSV export for Shopify's PO import.

## M4 · Supplier dispatch
1. Token service (random token, hash only, expiry), public confirmation page, states.
2. PO email (needs an email provider: decision pending).

## Later
Postgres and hosting, billing, App Store listing requirements. These need decisions outside the code.
