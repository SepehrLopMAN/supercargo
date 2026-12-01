# Architecture

## Components
```
Shopify admin (browser)            App server (Node, React Router)            Outside
 └─ embedded app pages ──session──▶ routes: authenticate → load → lib → render
    (Polaris web components)        app/lib/: plain, tested business logic
                                    invoice reader: CSV/XLSX, PDF text, OCR (in the app, no outside service)
                                    Prisma: SQLite in dev, Postgres later
                                    webhooks (HMAC): uninstall, compliance
                                    public supplier page (one-time token)   ◀── supplier
                         ──GraphQL──▶ Shopify Admin API 2026-10: products, inventory, purchase orders,
                                      transfers and shipments (received quantities), orders (sales counts)
```

## Data model
Ours (every table has `shopId`):

| Model | Key fields | Notes |
|---|---|---|
| Shop | domain, installedAt | One row per installed store, created on the first authenticated request |
| Supplier | name, email, leadTimeDays | Shopify has no supplier emails |
| SupplierAlias | supplierId, name | Other spellings of a supplier's name (vendor field, PO supplier name), stored normalised; one spelling maps to one supplier per shop |
| SupplierItem | supplierId, inventoryItemId, supplierSku, packSize, leadTimeOverrideDays | One supplier per inventory item for now |
| Invoice | purchaseOrderId, purchaseOrderName, status, invoiceNo, invoiceDate, currency, subtotal/tax/shipping/total, fileName, fileType, fileSize, storageKey, approvedAt, fileDeletedAt | `status`: uploaded, read, reviewed, approved. The file is in file storage under `storageKey`; null once deleted |
| InvoiceLine | invoiceId, position, description, supplierSku, quantity, unitPrice, lineTotal, confidence, flag, poLineId | Amounts as decimal strings; `flag` is set by code only. Composite key `(invoiceId, shopId)` |
| InvoiceDecision | invoiceId, flagKey, flagValues, decision, note | The merchant's accept or dispute on one difference the match found. Counts only while the difference shows the same numbers (`flagValues`) |
| Dispatch | poId, status, eta, tokenHash, supplierNote, expiresAt | Only the token's hash is stored |
| ReorderRun / ReorderLine | coverDays; dailySales, onHand, incoming, suggestedQty, finalQty | The merchant's edit is kept next to the suggestion |
| PurchaseOrderCheck | purchaseOrderId, state, name, supplierName, date, totals, checkedAt | The receiving state of a placed purchase order as last worked out from Shopify (`waiting` or `settled`). Derived data: replaced or deleted freely, no audit entries |
| AuditEntry | actor, action, entityType, entityId, before, after | Every write and approval; append-only |

### Shop scoping
One shop must never see or change another shop's rows. Three layers enforce it:
1. **One access path.** `app/lib/shop-data.ts` is the only module that queries these tables. `shopData(db, { shopId, actor })`
   returns the read and write functions, and each one filters by `shopId`. An id from another shop behaves like an id
   that doesn't exist. Routes get this object from `authenticateShop(request)` in `app/shop.server.ts`.
   The layout route only authenticates; each route that reads or writes data calls `authenticateShop`.
2. **The database.** Child tables reference their parent with a composite foreign key that includes `shopId`
   (`(supplierId, shopId) → Supplier(id, shopId)`), so a row can't point at another shop's parent even if code bypasses layer 1.
   Everything cascades from `Shop`, so deleting a shop removes all of its data.
3. **Tests.** `app/lib/shop-data.test.ts` runs against a real SQLite database built from the migration files and proves
   that a second shop can't read, modify or delete the first shop's rows. A new table gets the same tests.

Every write goes through a transaction that also stores an `AuditEntry`, so a change and its record succeed or fail together.

Shopify's (read through the API, not copied): InventoryItem (sku, vendor, unitCost, stock per location),
PurchaseOrder and its line items (totalQuantity, unitCost, supplierSku), transfers → shipments → shipment
line items (acceptedQuantity, rejectedQuantity, unreceivedQuantity), orders (quantities for sales velocity).

## Pages
| Route | Shows | Logic |
|---|---|---|
| `/app` | What needs the merchant: suppliers without an email address, and placed purchase orders of any age still waiting for stock. A plain message when there is nothing | `app/lib/home.ts` (pure `buildHomePage`), `app/lib/open-orders.ts` (which orders to check per load; the receiving state comes from the same `toRow` as the purchase orders page, so both pages agree) |
| `/app/purchase-orders` | Purchase orders, newest first, 20 per page; per line: ordered, accepted, rejected, in transit, not shipped | `app/lib/receiving.ts` (pure join of an order and its shipments), `app/lib/purchase-orders-page.ts` (paging, row building, error mapping) |
| `/app/suppliers` | Saved suppliers (email, lead time, a flag when the email is missing), supplier names found in Shopify that are not saved yet, and a form to add one | `app/lib/supplier-names.ts` (pure grouping and matching of names), `app/lib/suppliers-page.ts` (loading, form parsing, create and update) |
| `/app/suppliers/:id` | Edit one supplier's name, email and lead time | `app/lib/suppliers-page.ts` |
| `/app/suppliers/:id/items` | The items bought from one supplier: pack size, supplier SKU and a lead time of its own per item | `app/lib/supplier-items-page.ts` |
| `/app/invoices` | Upload a supplier invoice against a purchase order; the uploaded invoices with their status | `app/lib/invoice-file.ts` (type and size checks), `app/lib/invoices-page.ts` (form handling, list rows), `app/lib/upload.ts` (body size limit) |
| `/app/reorder` | Items to reorder from a sales file the merchant uploads, grouped by saved supplier, then product vendor, then "No supplier"; the numbers behind each suggestion; editable quantities; a CSV per supplier made in the browser | `app/lib/sales-csv.ts` (units per SKU), `app/lib/reorder-page.ts` (suggestion lines, groups, quantity check, CSV), `app/lib/reorder-load.ts` (form checks, which items, stock and on order) |
| `/app/purchase-orders/csv`, `/app/suppliers/csv`, `/app/invoices/csv` | CSV downloads of the three lists (no page; the list pages fetch them) | `app/lib/csv.ts` (quoting, formula escaping, the response), `app/lib/list-csv.ts` (columns and loading) |

**CSV downloads** (product principle 2). Each list page has a download button for the whole list, not only
the page on screen: purchase orders one row per line with ordered, accepted, rejected, in transit, not shipped
and extra received; saved suppliers with email, lead time and other spellings; invoices with status and the
values read from them. Money is a decimal string without the currency code (a separate column has it), dates
are YYYY-MM-DD. Files are UTF-8 with a byte order mark and CRLF line ends. Text that starts with `=`, `+`, `-`,
`@`, a tab or a carriage return gets a leading `'` so a spreadsheet doesn't run it as a formula; plain numbers
such as `-2.50` are left as numbers. The button fetches the file (App Bridge adds the session token to the
app's own fetch requests, a link navigation would not carry it) and saves the response. The purchase order
download reads every order's shipments, so it stops with a message past 500 orders rather than send an
incomplete file; the invoice download takes the newest 10,000.

**Home.** The home page reads the saved suppliers and looks for open purchase orders side by side. An order
is open when it is placed and a line that can be matched to shipments still has units to come; rejected units
count as arrived. A draft, a received order, an order without quantities and an order whose only outstanding
line belongs to a deleted product are never listed, because nothing the merchant does would clear them. If
purchase orders can't be read, the supplier half is still shown with a warning.

**Open orders of any age** (`app/lib/open-orders.ts`). A received order stays `ORDERED` in Shopify forever, and
working out an order's receiving state costs about three queries, so the app does not check every order on
every load. It reads the list of orders without lines (`listPurchaseOrderSummaries`, a query per 250 orders),
and remembers the result of each check in `PurchaseOrderCheck` as `waiting` or `settled`. Each load checks at
most `CHECKS_PER_LOAD` (20) placed orders, with their lines read in one query (`getPurchaseOrders`):

1. up to half the budget for orders last seen waiting, the longest unchecked first, so their totals stay current;
2. orders never checked, newest first;
3. the rest of the waiting ones;
4. settled orders last checked more than 7 days ago, in case one was reopened (for example a new transfer on a
   received order).

The page lists every placed order last seen waiting, newest first, with the totals of its last check. While some
placed orders have never been checked, the page says how many and does not claim that nothing needs attention;
a store with 5,000 orders is fully checked after 250 loads, and one with 100 after 5. Checks of orders that are
deleted in Shopify or back to draft are forgotten. A Shopify failure keeps the checks finished before it. The
purchase orders page also records what it works out for the placed orders it shows, so the two pages share
their results.

Known limits: totals shown for a waiting order can be up to a few loads old when more than 10 orders are
waiting. A settled order that is reopened is listed again within 7 days of its last check, or at once when its
page of the purchase orders list is opened. The list read stops with a limit error after 5,000 orders. Nothing
runs in the background: orders are only checked while someone opens a page.

**Received state.** A purchase order's own status never becomes "received", so `deriveReceiving` works it out
from shipment lines, which are keyed by inventory item. When an order lists one item on several lines, received
units fill those lines in order and any surplus is shown as over-received on the last. Items that arrived
without being on the order are reported, not dropped. The list of orders is read without lines; lines (one
query for the page) and shipments are fetched only for the orders on the visible
page. A Shopify API failure is shown on the page as a plain-language message; nothing is partially rendered.

**Supplier names.** Shopify has no supplier record that products point at. Names exist as free text in two
places: the product vendor field and the supplier name on a purchase order. The suppliers page reads both and
compares them with the saved suppliers. A spelling belongs to a saved supplier when it equals one of the
supplier's saved spellings (case and spacing ignored), or when a looser comparison points at exactly one
supplier. The looser comparison (`matchKey`) also ignores punctuation, "&" versus "and", a leading "the" and
trailing legal forms such as "Ltd" or "Inc". Spellings that match no supplier are grouped by the same key and
offered as suggestions; adding one saves its other spellings as aliases in the same transaction. A spelling
that loosely matches two saved suppliers is never assigned automatically: the merchant picks "Same as ..." or
adds it as a new supplier. A group is named after a product vendor's spelling when there is one, because the
vendor list holds each name once while purchase orders repeat a name per order, so their counts can't be
compared. The reads (database, vendors, order names, the store's name) run side by side. If the vendor or
order name read fails, the saved suppliers and the names from the other read are still shown and the page
says what is missing.

Shopify writes the store's own name into the vendor field of a product saved without a vendor, so nearly
every store has its own name among its vendors. That vendor name is dropped before matching when it equals
the store's name (case and spacing ignored), unless the merchant saved it as a supplier or as one of a
supplier's spellings. The comparison is exact on purpose: a looser one would hide "Acme Ltd" from a store
called "Acme". Names on purchase orders are never dropped, since only the merchant types them. If the
store's name cannot be read, nothing is dropped; the failure is logged and not shown.

Known limits: a loose match is shown on the page but not saved, so `suppliers.findByName` (exact spellings
only) does not see it; code that matches names later should use `matchNames` as well. Names are read from
Shopify on every page load, and the purchase order read stops with a limit error after 5,000 orders. Only
the store's current name is known: products saved without a vendor before the store was renamed keep the
old name, which is still offered as a supplier.

**Supplier items.** The items page offers the stock items Shopify ties to a supplier's name: the variants of
products whose vendor is one of the supplier's spellings, and the lines of its purchase orders. Which spellings
are the supplier's is decided by `matchNames` over the same sightings as the suppliers page
(`shopifySightings`), so the two pages agree; a spelling that could be two suppliers belongs to neither.
Variants are found with one `productVariants` search per group of ten vendor names. Shopify's search may match
more loosely than the app compares names, so each result is checked against the spellings again.

An item becomes the supplier's own when the merchant saves something for it (a `SupplierItem` row). The form
saves a whole page of rows at once: every row is validated first and nothing is written if one is invalid; a
row that was never saved and still has only the defaults (pack size 1, no SKU, no lead time) is skipped; each
write is its own transaction with an audit entry. The supplier SKU from the supplier's newest purchase order
is shown under the SKU field as a hint, never put into it: a prefilled value would be saved, and the item
linked, by the next save of any row on the page. An item saved for another supplier is listed apart and is
only moved when the merchant presses "Move to this supplier" (`supplierItems.move`, which keeps the item's
values; a save calls `supplierItems.set` with `keepSupplier`, which refuses to move). An item that is saved
for the supplier but no longer tied to it in Shopify stays on the page, with its name read by ID. If the
store's name cannot be read, the page warns that its list may be wrong, since a product saved without a
vendor then cannot be told from the supplier's.

The limits on pack size, lead time and SKU length live in `app/lib/limits.ts`, shared by the data layer, the
form parser and the form fields.

Known limits: the page reads the vendor list, every purchase order (without lines), the lines of the
supplier's own purchase orders and the supplier's variants on each load,
and stops with a limit error after 2,000 variants for one group of vendor names. An inventory item ID in a
hand-made request is checked for its form, not for existing in the store, and "Move to this supplier" can
move any saved item of the shop, not only one Shopify ties to this supplier. A saved item can be reset to the
defaults but not removed. Edits on one page of rows are lost when moving to another page without saving. The
"Saved N items" count is taken before each write, so two saves of the same form at the same moment can both
count a row that only one of them wrote.

**Invoices.** The upload form takes a purchase order (from Shopify's list, checked again on submit, and its
name kept with the invoice) and one file. The request body is read with a cap of 10 MB plus 64 KB, so an
oversized upload is cut off instead of buffered. The file's type is read from its bytes (`sniffFileType`):
`%PDF-`, the PNG and JPEG signatures, a ZIP archive holding `xl/workbook.xml` for XLSX, and for CSV text
without control characters (any 8-bit encoding; UTF-16 is refused). The name's extension must agree with the
bytes. The file name is stored cleaned (no folders, control or direction characters, at most 200 characters).
An invoice that is not approved can be deleted with its file; an approved one stays as the record of the cost
change.

**Invoice review** (`/app/invoices/:id`, `app/lib/invoice-review.ts`). An uploaded invoice is read on request
(**Read the file**: the local reader, values and lines saved, status `read`) or typed in by hand. Every value
can be corrected and lines added or removed; each save re-runs `matchInvoice` against the order, its receiving
(from shipments) and the saved supplier SKUs. Lines keep their IDs across corrections, so a difference is
named `<line id>:<kind>` (`invoice:<kind>` for the whole invoice). A decision (accept, or dispute with a note)
stores the difference's numbers as the server's match shows them, never as the form sent them; when a
correction changes those numbers the difference is open again. Lines read below 0.8 confidence are marked.
The summary shows open differences and the amount in dispute: per line the largest disputed amount (a line's
quantity and price differences overlap), plus whole-invoice differences. With nothing open the invoice is
`reviewed`; reopening a difference moves it back to `read`. Shopify is only read; nothing is written there.

**Approve and dispute** (`app/lib/invoice-approve.ts`). **Approve invoice** re-runs the match and approves only
when no difference is open (a decision on numbers that changed since no longer counts). The data layer sets
`approved`, `approvedAt` and `approvedBy` (the audit actor) in one transaction with an `invoice.approve` audit
entry that holds the summary: accepted and disputed counts, the amount in dispute and the accepted price changes.
An approved invoice can't be corrected, decided on or deleted, and its file's 30-day retention starts. The page
lists the accepted price changes as unit costs to update.

**Update unit costs** (`app/lib/cost-update.ts`). After approval, a separate confirmation lists each accepted
price next to the item's cost in Shopify now, and what will happen to it: update, already set, item deleted,
another currency than the store, or two lines with different prices for one item (the last three are left for
the merchant). Only after **Update costs in Shopify** does the app call `inventoryItemUpdate` (scope
`write_inventory`, the app's only write), one item at a time. Every attempt is written to the audit log
(`invoice.update_costs`, with what was updated, skipped and refused); `Invoice.costsUpdatedAt` is set only when
nothing was refused, so a failed item can be retried and an item already updated is not written twice.

**Dispute summary.** With any disputed difference it shows a ready-to-send message for the supplier (each disputed line with its
numbers and note, then the amount in dispute), a copy button and a `mailto:` link addressed to the saved
supplier whose name or other spelling matches the order's supplier. No email is sent by the app. The body is
left out of the link above 1,800 characters, and the page asks the merchant to paste the copied text.

**Home: invoices waiting.** Home lists up to 10 invoices not approved yet, oldest first, with the step each waits
for (read, decide, approve) and the total count.

**File storage and retention.** `app/lib/file-storage.ts` defines `FileStorage` (`put`, `get`, `delete`,
`deleteShop`). The app uses `localDiskStorage` on the folder in `INVOICE_STORAGE_DIR`, by default
`uploads/invoices` in the working directory (ignored by git). Keys are `<shopId>/<random UUID>`, made by the
app and checked so that no key can name a path outside the folder (`app/lib/storage-key.ts`, kept free of
Node modules because `shop-data.ts` uses it and route modules import `shop-data.ts`); files are written under a temporary name
and renamed, readable by the server's user only. A hosted store can implement the same interface.
An invoice's file is deleted `INVOICE_FILE_RETENTION_DAYS` (30) days after approval; the row and its lines
stay, with `fileDeletedAt` set. The rule runs for the shop on each load of the invoices page, and for all
shops once on the first authenticated request after the server starts and then hourly
(`app/invoice-files.server.ts`). Every upload, file read and deletion writes an audit entry
(`invoice.upload`, `invoice.file.read`, `invoice.delete`, `invoice.file.delete`).

Known limits: the list shows the newest 200 invoices. Files are kept on the server's own disk, so a host
with an ephemeral disk loses them on a restart and needs a persistent volume or another `FileStorage`. Retention
runs only while the server runs; a file is deleted at the first sweep after its 30 days, not at the exact
moment. A file that was stored when its row could not be written is removed again, but a crash between the
two can leave a file without a row.

**Forms.** Form fields are parsed and validated on the server (`readForm` plus the checks in
`app/lib/shop-data.ts`); a rejected form is returned with the typed values and one message per field, and
nothing is written. A supplier id from another shop gives the same 404 as an unknown id.

## Webhooks and data deletion
Routes verify the HMAC with `authenticate.webhook` (an invalid signature gets a 401 from the library) and call
`handleShopWebhook` in `app/lib/webhooks.ts`, which decides what happens to stored data:

| Topic | Effect |
|---|---|
| `app/uninstalled` | Deletes the store's uploaded files, then its sessions, its `Shop` row and, by cascade, every row it owns. A store that reinstalls starts empty. If the files can't be deleted the rows are kept, so Shopify's retry finishes the job. |
| `shop/redact` | The same deletion. Normally finds nothing left, because the uninstall already ran. |
| `customers/data_request`, `customers/redact` | Nothing to return or erase: the app stores no customer or order data. A table that ever holds customer data must be handled here. |

- Handlers are safe to repeat; Shopify retries webhooks and can deliver one twice.
- An uninstall webhook triggered before the store's current install (a delayed delivery after a reinstall) is
  ignored, so it can't wipe the new install. `shop/redact` is always carried out.
- Each webhook writes one log line with the topic, shop, webhook id and outcome. Payloads are never logged:
  compliance payloads contain customer emails and phone numbers.

## Shopify API access
`app/lib/shopify/` is the only code that queries the Admin GraphQL API. A route passes it the `graphql`
function of its authenticated admin context.

| Module | Reads |
|---|---|
| `client.ts` | `runQuery` (one query, typed errors, throttle retries) and `fetchAll` (a connection to its end) |
| `purchase-orders.ts` | Purchase orders with all their lines; the list without lines (`listPurchaseOrderSummaries`); chosen orders by ID with their lines (`getPurchaseOrders`) |
| `shipments.ts` | Transfers → shipments → shipment lines for a purchase order, and received totals per item |
| `inventory.ts` | Inventory items by ID: SKU, vendor, unit cost, stock per location; or only their names |
| `variants.ts` | Variants of the products with given vendor names, as stock items |
| `shop.ts` | The store's name |

- **Typed queries.** Queries are `#graphql` strings. `npm run graphql-codegen` validates them against the
  2026-10 schema and writes their result types to `app/types/` (committed, except the schema dump). Run it
  after changing a query; an unknown field fails the command. Modules map responses to their own small
  types, so the rest of the app never depends on Shopify's shapes.
- **Errors.** Every failure is a `ShopifyApiError` subclass: `ShopifyThrottledError` (still throttled after
  the retries), `ShopifyAccessError` (missing scope), `ShopifyGraphqlError`, `ShopifyResponseError` (no data,
  malformed value, object not found) and `ShopifyLimitError`.
  A page shows the merchant a plain message for these, and the route writes the cause to the server log as one
  line (`loadFailureLine` in `app/lib/load-problem.ts`): what was being read, the error type, its message and
  any GraphQL error codes.
- **Throttling.** A throttled query waits for the time the response's cost data says the bucket needs,
  bounded to 1–10 seconds, and is tried up to 4 times in total.
- **Pagination.** Connections are read to the end. Nested connections that overflow are continued with
  follow-up queries. Nothing is silently truncated: a connection the code can't finish throws.
- **Query cost.** Page sizes keep a query's requested cost under Shopify's 1,000-point single-query limit,
  which is why shipments are read level by level instead of in one nested query.
- **Money** stays a decimal string with its currency, as Shopify sends it.

## Platform facts that shape the design (verified on a development store, API 2026-10)
- `inventoryPurchaseOrders` returns line items with quantity, unit cost and supplier SKU. Received quantities
  live on transfer shipment lines, not on the purchase order.
- Purchase order status has only `DRAFT` and `ORDERED`; a fully received PO stays `ORDERED`. Received state
  must be derived from shipments.
- Shopify's "incoming" inventory counts a PO only once a shipment is in transit. Reorder must add open,
  unshipped PO quantities itself, or it suggests ordering the same stock twice.
- The Order object is protected customer data. Only Reorder needs it (sales counts), which requires Shopify's
  protected-data review before an App Store listing. Invoice check and dispatch don't.
- The PO API is read-only, so reorder suggestions end in a CSV for Shopify's PO import.

## Invoice reading
`app/lib/invoice-reader/` turns an uploaded file into invoice fields behind one interface,
`InvoiceReader.read(file, options) → { method, header, lines, columns, warnings }`. Every value is a string as
read (amounts as plain decimal strings) or null, with a confidence from 0 to 100 per field; a reader never
guesses a number, and never decides whether the invoice is right. `toInvoiceInput` hands the values to
`match()`. Decision: `docs/decisions/0003-local-invoice-reader.md`.

- **`localInvoiceReader`** (default), all inside the app with open-source libraries and no network request:
  - CSV: UTF-8 or Windows-1252, delimiter detected (`,` `;` tab `|`), RFC 4180 quoting (`csv.ts`).
  - XLSX: the first sheet of the workbook, read from the ZIP with `fflate` and a small XML scanner; numbers
    shown the way Excel shows them, rounded to 15 significant digits on the text (`xlsx.ts`).
  - PDF with a text layer: `pdfjs-dist` gives the words with positions (`pdf.ts`).
  - Scanned PDF (fewer than 20 characters of text) and PNG/JPEG: pages rendered with `@napi-rs/canvas`, words
    read by `tesseract.js` with the English data from `@tesseract.js-data/eng` (`ocr.ts`). At most 5 pages;
    images over 40 megapixels are refused before decoding (`image-size.ts`).
  - Positioned words become rows and cells, and cells are lined up under the table header's columns
    (`layout.ts`). Every format ends in one table reader (`table.ts`): the header row is found by its labels
    in common spellings (`columns.ts`), lines are rows with an amount and a description or SKU, a totals row
    (subtotal, tax, shipping, total) ends the table, and the invoice number, date and currency are read from
    labelled cells. Amounts like `1,234.50`, `1.234,50`, `(5.00)` and `€3.50` are read as text
    (`values.ts`); dates where day and month could be swapped are left empty with a warning.
  - The merchant can pick other columns for a CSV or XLSX file (`options.columns`); the detected header texts
    are returned for that.
- **`fakeInvoiceReader`** returns a fixed result, for tests and for building the review screen.
- **Accuracy harness** (`app/lib/invoice-accuracy/`, `npm run invoice:accuracy`): synthetic invoices with known
  answers, generated in code in each format and layout; scores any `InvoiceReader` per field and per line
  (found, correct, wrong, missing), with time and cost per invoice. A test keeps the local reader at or above
  the committed baseline (`docs/testing/invoice-accuracy-baseline.json`, report in `invoice-accuracy.md`).
  Pictures are drawn in Liberation Sans from pdfjs-dist so OCR sees the same pixels on every machine.
- Anything not read lands as null (`method: "none"` with a warning for unreadable files), so manual entry is
  always the fallback. An AI reader can be added later as another implementation of the same interface.

## Flows
**Invoice check.** Upload invoice and pick the PO → the local invoice reader turns the file into header
fields and lines (values it can't read stay empty) → the merchant checks and completes them → read PO lines
and received quantities → `match()` pairs lines and sets flags (plain code) → merchant resolves each flag →
approve → unit cost written to Shopify → audit entry.
States stored on the invoice: uploaded → read → reviewed → approved. Approval starts the file's 30-day
retention period (the file is deleted, the lines are kept). Nothing changes in
Shopify without approval, even on a perfect match.

**Supplier dispatch.** Merchant sends a PO → server reads it, creates a random token (hash stored, 30-day
expiry) → email with the link → supplier confirms, confirms with changes, or declines, with an ETA.
States: Sent → Opened → Confirmed | Changed | Declined; Sent → Overdue (3 days); Sent → Expired (30 days).

**Reorder.** Load stock per location, incoming, open PO quantities and the sales from the merchant's file (see `docs/decisions/0004-reorder-sales-from-a-file.md`) → per item:
`suggested = ceil(dailySales × (leadTime + coverDays) − (onHand + incoming + onOrder))`, rounded up to the pack
size, never below 0 → grouped by supplier → merchant edits → CSV export for Shopify's PO import. No AI:
arithmetic is cheaper, explainable and testable.

`onOrder` (`app/lib/on-order.ts`, `onOrderNotShipped`) is what Shopify's `incoming` leaves out: units on placed
(`ORDERED`) purchase orders that are not yet accepted, rejected or on a shipment. It is the `notShipped` of
`deriveReceiving` per line, summed per inventory item over all open orders, with each order's share kept so the
page can show where the number came from ("6 on #PO12, 4 on #PO15"). Units in transit are not added (Shopify's
`incoming` has them), draft orders and draft shipments add nothing to `incoming`, so a draft order counts 0 and
a draft shipment's units still count as on order. Rejected units count as arrived. Lines whose product was
deleted are left out. An over-delivery on one order does not reduce what another order still owes.
