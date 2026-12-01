# Roadmap

Each item became one issue and one pull request. Order mattered: later milestones build on the shared core.

**Status:** M0 to M3 are complete; that is the MVP. Nothing under "Later" is built.

## Product principles
These apply to every milestone. A change that breaks one needs a decision record in `docs/decisions/`.
1. **One job, done completely.** The invoice check (M2) comes first and must be finished end to end before the
   app grows sideways. New features wait until the existing ones are complete and tested on a development store.
2. **Work alongside the merchant's spreadsheet, not instead of it.** Every list the app shows (purchase orders,
   suppliers, invoice check results, reorder suggestions) can be downloaded as CSV. Nothing requires the merchant to
   move their whole process into the app.
3. **No silent side effects.** The app never changes Shopify data without an explicit approval on a screen that
   shows exactly what will change. Every change is written to the audit log. Scopes stay minimal.
4. **Show the working.** Every flag and suggestion states the numbers it came from (for example "invoiced 12,
   ordered 10" or "sold 14 in 30 days, 6 on order"), and the merchant can override it.
5. **No lock-in.** A merchant can export all of their data at any time; uninstalling removes it.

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
2. Upload: type and size limits, storage abstraction (local disk by default), retention rules (file deleted
   30 days after approval, lines kept).
3. Extraction behind an interface: a fake for tests and development, and a local reader by default (CSV/XLSX, PDF
   text layer, open-source OCR for scans, manual entry as the fallback). An AI reader is an optional later
   implementation, never required (decision 0003).
4. Review screen: differences per line, a decision per flag, approve.
5. Approve: audit entry, dispute summary for the supplier (copy and `mailto:`), accepted price changes listed
   as unit costs to update, then written to Shopify (the `write_inventory` scope) after a confirmation that
   shows each change against Shopify's current cost.
6. Accuracy harness: synthetic invoices with known answers; reports line accuracy per reader.

## M3 · Reorder
1. Suggestion logic with open, unshipped PO quantities counted as on order (tests for partial and full receipt).
2. Reorder page grouped by supplier, editable quantities, CSV export for Shopify's PO import. Sales come from a file the merchant uploads (`docs/decisions/0004-reorder-sales-from-a-file.md`).
3. CSV download on every list page (purchase orders, suppliers, invoice check results), per principle 2.

## Later
Not built; possible next steps:
- Supplier dispatch: a one-time confirmation link for a purchase order, and sending the order from the
  merchant's own email. Deferred per principle 1.
- An optional AI invoice reader for unusual layouts, as another implementation of the reader interface
  (decision 0003). The local reader stays the default.
- Postgres, hosting, billing and the App Store listing requirements.
