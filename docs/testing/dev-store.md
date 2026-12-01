# Testing on a development store

Unit tests cover the logic in `app/lib/`. They can't show that the app installs, that pages render inside the
Shopify admin, that Polaris form fields submit, or that Shopify's live responses have the shape the queries
expect. Those are checked by hand on a development store, following this guide.

The checks themselves are issues with the `store-test` label. Each one lists what to do and what the correct
result is. This guide covers what they share: starting the app, the test data, the results to expect, where to
look when something fails, and how to report.

The first run was made in November 2026 on a development store (issues #27 to #32). What it corrected is
written into this guide; where an old issue and this guide disagree, the guide is right.

## What is already checked without a store
- `npm run check` and `npm run build`.
- The migrations in `prisma/migrations` produce the schema in `prisma/schema.prisma`.
- The built server starts; `/` and `/auth/login` answer 200.
- Each webhook route answers 400 to a request without a signature and 401 to one with a wrong signature.
- The invoice reader (`app/lib/invoice-reader/`) reads the same synthetic invoice from CSV (comma and
  semicolon with decimal commas), XLSX, a PDF with a text layer, a scanned PDF, PNG and JPEG, with every
  network call blocked during the tests. It has no page yet; the review screen (#57) will show its output.
- Reader accuracy: `npm run invoice:accuracy` reads 15 synthetic invoices (CSV, XLSX, text PDFs in several
  layouts, photos, scans, plus low-resolution, heavily compressed and crooked images) and reports per field and
  per line how many values were found, correct, wrong or missing, the time per invoice and the cost (0 for the
  local reader). `npm test` fails if any invoice reads worse than `docs/testing/invoice-accuracy-baseline.json`.
  Expected today: every clean file fully correct; the low-resolution image and the crooked scan mostly missed;
  the day/month-ambiguous date left empty. Results in `docs/testing/invoice-accuracy.md`.

Everything behind sign-in is only checked on a store.

## Start the app
Requirements: Node.js 22.12 or newer, a Shopify Partner account with access to the app, and a development store.

```bash
npm ci
npm run dev
```

- The first run asks you to log in to Shopify in the browser and to pick the development store. `shopify.app.toml`
  is already linked to the app, so `npm run config:link` is only needed if the CLI asks for it.
- The CLI applies the database migrations, starts a tunnel and prints a preview link. Open it (or press `p`).
  The app opens inside the admin: the title bar reads "Supercargo" and the page is headed "Needs attention".
- **There is no install screen.** `shopify app dev` installs the development preview itself and logs the
  permissions it granted: `Access scopes auto-granted: read_inventory, read_inventory_purchase_orders,
  read_inventory_shipments, read_inventory_transfers, read_locations, read_products, write_inventory`. That line
  is the check: seven scopes, all `read_` except `write_inventory` (used only to update unit costs after an
  invoice is approved). Stop and report if it lists anything else. Shopify's consent screen
  only appears for an install that does not come from the CLI.
- Keep the terminal visible. It is the server log, and the checks refer to lines in it.
- The CLI sets `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL` and `SCOPES` itself. No `.env` file is
  needed.
- On a first run, and after `--reset`, the CLI sends the app an `app/uninstalled` webhook for the store by
  itself. The app treats it like any uninstall and deletes what it stored for that store, which on a first run
  is nothing. The log line then reads `"action":"nothing_to_delete"`.
- The first page takes 5 to 10 seconds while the development server prepares its files. Later pages are fast.

To start again from an empty app database, stop the CLI and delete `prisma/dev.sqlite`. The next `npm run dev`
recreates it.

On Windows, closing the terminal can leave the CLI running. The next start then stops with "Another `shopify
app dev` is already running": end the leftover `node` process (Task Manager, or `taskkill /PID <id> /F`) and
start again.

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
| `The Brass Lantern` | 1 draft product | Shopify lists the vendor of a draft product too |
| `Çınar Tekstil` | 1 product | non-ASCII letters are kept |
| `Alder Goods` | 1 product | becomes ambiguous once two similar suppliers are saved |
| `Kestrel Supply` | 1 product | grouped with a purchase order's supplier name |
| (empty) | 1 product | Shopify fills in the store's own name, which the app does not offer as a supplier |

Shopify accepts the file unchanged. Unit costs are taken in the store's currency, whatever it is. If an import
is ever rejected, note the message in the report and create the products by hand: only the title, the vendor
and "Track quantity" matter.

### Purchase orders
Create these in the Shopify admin under Products → Purchase orders.

| | Supplier | Lines | State to reach |
|---|---|---|---|
| **A** | `Kestrel Supply Inc.` | Packing Tape × 10, Jute Twine Roll × 6 | Ordered. Receive inventory: Packing Tape 10 accepted; Jute Twine Roll 3 accepted and 1 rejected, the other 2 left unreceived |
| **B** | `Northwind Paper Co.` | Kraft Mailer Box Small × 20 | Left as a draft |
| **C** | `Harbor & Vine` | Glass Jar 250 ml × 12 | Ordered, nothing received |

Receiving is not done on the purchase order itself. The steps in the admin are:

1. **Create purchase order**: pick or create the supplier (a separate record in Shopify; only "Company" is
   needed), pick the destination, add the products and quantities, **Save**. This is a draft, which is all B needs.
2. **Mark as ordered**. This is all C needs.
3. **Create transfer** on the ordered purchase order. The transfer starts as a draft with every line at its
   full quantity.
4. **Mark as in transit** on the transfer. Shopify creates the shipment by itself.
5. **Receive items**: each line takes an action (Accept or Reject) and a quantity. The "+" at the end of a line
   adds a second row for the other action, which is how 3 accepted and 1 rejected go on one line. **Save**.

The 2 units of Jute Twine Roll that were not received stay "In transit" on the shipment, and the transfer
stays "In progress".

Purchase orders that already exist in the store are fine. They appear on the page as well and are worth comparing
with what the admin shows.

## What the app should show with this data

**Purchase orders page**, newest first:

| | Badge | Text under the name | Lines |
|---|---|---|---|
| **C** | Not received | 0 of 12 units accepted | Glass Jar 250 ml: Ordered 12, Not shipped 12, "Waiting" |
| **B** | Draft | Created <date>, no units text | Kraft Mailer Box Small: Ordered 20, Not shipped 20, "Waiting" |
| **A** | Partially received | 13 of 16 units accepted, 1 rejected, 2 in transit | Packing Tape: 10 of 10 accepted. Jute Twine Roll: Ordered 6, Accepted 3, Rejected 1, In transit 2, Not shipped 0, "Partial" |

- "Not shipped" is the ordered quantity minus everything that arrived or is on a shipment. A draft has no
  shipment, so its whole quantity is not shipped.
- The admin's purchase order list says "Received 14 of 16" for A, because it counts the rejected unit as
  received. The app counts 13 accepted and 1 rejected. Both are right.
- Unit costs show the currency's decimals, for example `1.20 AMD` or `1200 JPY`. A line without a cost shows "—".
- A product without options has no variant name after its title. (Shopify calls that variant "Default Title";
  the app leaves it out.)

**Suppliers page**, before anything is saved, under "Found in Shopify, not saved yet":

| Name | Also written as | Found as |
|---|---|---|
| Alder Goods | | Product vendor |
| Çınar Tekstil | | Product vendor |
| Harbor & Vine | Harbor and Vine Ltd | Product vendor, Purchase orders |
| Kestrel Supply | Kestrel Supply Inc. | Product vendor, Purchase orders |
| Northwind Paper Co. | northwind paper | Product vendor, Purchase orders |
| The Brass Lantern | | Product vendor |

- The store's own name is not in the list, although "Gift Tag Set" carries it as its vendor.
- Vendors of products that were already in the store are listed as well.

**Home**, before anything is saved: "Add your suppliers", and A and C under the purchase orders waiting for
stock. B is a draft and is not listed. Once suppliers are saved, the ones without an email address are listed.

Open orders of any age. The home page checks at most 20 placed purchase orders each time it opens and
remembers the result, so on a store with more than 20 placed orders:

- The first visit says how many placed purchase orders "have not been checked yet". Each reload lowers that
  number by up to 20 (fewer once some orders are known to be waiting) until the message disappears. An open
  order older than the 20 newest, for example C if 20 newer orders were placed after it, appears once its turn
  comes and stays listed on later visits.
- Receive the rest of an open order in the admin: it leaves the list within a few visits, at once when its
  page of the purchase orders list is opened first.
- Delete a purchase order, or a draft that was listed before: it is never listed.

With 20 or fewer placed orders, everything is checked on the first visit, as before.

**Supplier items page** (a saved supplier, then "Items"). Save "Kestrel Supply" with "Kestrel Supply Inc." as
another spelling, and "Harbor & Vine" with "Harbor and Vine Ltd", before opening their items.

| Supplier | Item | Badges | Under the name |
|---|---|---|---|
| Kestrel Supply | Jute Twine Roll | Purchase orders | SKU SMP-TWINE |
| Kestrel Supply | Packing Tape | Product vendor, Purchase orders | SKU SMP-TAPE |
| Harbor & Vine | Cork Lid 70 mm | Product vendor | SKU SMP-LID-70 |
| Harbor & Vine | Glass Jar 250 ml | Product vendor, Purchase orders | SKU SMP-JAR-250 |

- Jute Twine Roll's vendor is `Alder Goods`. It is on Kestrel Supply's list only because it is on purchase
  order A, so it has no "Product vendor" badge.
- Every row starts with pack size 1 and empty supplier SKU and lead time.
- When a line is added to a purchase order, Shopify fills its supplier SKU with the item's own SKU. The app
  does not show that as a hint. "On purchase orders: …" under the supplier SKU field appears only when a
  purchase order line has a different supplier SKU, for example one typed into a line of a new draft order.
- Saving a pack size of 6 and a supplier SKU shows "Saved 1 item." and a "Saved" badge. Saving again with no
  change shows "Nothing had changed." A pack size of 0 or a lead time over 3650 days is refused, and the typed values
  stay in the form.

## Invoices
Make three small files by hand; their contents are made up and only their type matters.

| File | How to make it |
|---|---|
| `test-invoice.csv` | A text file with `Description,Qty,Unit price` and a line `Glass Jar 250 ml,12,1.20` |
| `test-invoice.pdf` | Print the CSV (or any page) to PDF |
| `renamed.pdf` | A copy of a PNG screenshot, renamed to end in `.pdf` |

Open **Invoices** in the app's navigation.

| Do | Expected |
|---|---|
| Open the page | "Upload a supplier invoice" with a purchase order list (newest first, e.g. `#PO3 · Harbor & Vine · <date>`, a draft marked "(draft)") and a file field; "No invoices uploaded yet." |
| Upload `test-invoice.pdf` for C | The page reloads; the list shows the file, "PDF, <size>", C's name, an "Uploaded" badge and today's date. The file field is empty again |
| Upload `test-invoice.csv` for A | Listed as "CSV" in the same way |
| Upload `renamed.pdf` | Refused: "The file's contents don't match its name. …". Nothing is added to the list |
| Upload a `.docx` or `.txt` file | Refused: "Upload a PDF, CSV, XLSX, PNG or JPEG file." |
| Upload a file over 10 MB (any PDF, or a large photo saved as JPEG) | Refused: "The file is larger than 10 MB." |
| Press **Upload** with nothing chosen | Either the form marks the missing fields before sending, or the page answers "Choose a purchase order" and "Choose a file to upload". Nothing is added |
| Press **Delete** on the CSV invoice | It disappears from the list |

Then check the server side:

- `uploads/invoices/<Shop id>/` holds one file per listed invoice, with random names (no file names, no
  extensions). The deleted invoice's file is gone.
- In `npx prisma studio`: `Invoice` has the rows with status `uploaded`; `AuditEntry` has `invoice.upload` for
  each upload and `invoice.delete` for the deletion.
- Uninstall (below): `uploads/invoices/<Shop id>/` is removed together with the rows.

### Invoice review
Make `review-invoice.csv` for purchase order A. Use the unit costs A shows in the admin: write `<tape cost>` as
the Packing Tape cost plus 0.50 and `<twine cost>` as the Jute Twine Roll cost unchanged; the totals column is
quantity × price.

```
Description,Qty,Unit price,Total
Packing Tape,10,<tape cost>,<10 × tape cost>
Jute Twine Roll,6,<twine cost>,<6 × twine cost>
Bubble Wrap Roll,1,5.00,5.00
```

Upload it for A, then press its file name in the list to open the review page.

| Do | Expected |
|---|---|
| Open the review page | "Read the invoice" with a **Read the file** button and an empty "Correct the values" form with one blank line |
| Press **Read the file** | Banner "The file was read…"; the form holds the three lines. Status on the Invoices page becomes "Read" |
| Look at "Invoice against order" | Packing Tape paired with A's tape line ("matched by description"): "Billed at <tape cost> each, ordered at <A's cost> (difference 0.5)", amount at stake 5.00. Jute Twine Roll: "Billed for 6, 3 accepted", amount at stake 3 × twine cost. Bubble Wrap Roll: "Not on the order", "Billed 5, but not on the order (or not recognised)" |
| Summary | Supplier `Kestrel Supply Inc.`, invoice "No number · no date" (the CSV has neither), order total and accepted total at cost, "Open differences" 3, "In dispute (0)" 0.00 |
| Accept the tape difference | Its badge shows "Accepted"; open differences 2 |
| Choose Dispute with no note and save | "Add a note saying what you dispute"; nothing changes |
| Dispute the twine line with the note "3 still missing", and the bubble wrap with "Not ordered" | Both show "Disputed"; open differences 0; in dispute (2) is 3 × twine cost + 5.00; the invoice's status becomes "Reviewed" |
| In the form, change the twine quantity to 4 and press **Save and check again** | The twine flag reads "Billed for 4, 3 accepted" and is open again (the decision was on 6); status back to "Read" |
| Tick **Remove** on the bubble wrap line and save | The line and its flag are gone; the amount in dispute drops by 5.00 |
| Type `Freight`, total `-2` in the blank line and save | A new line "Not on the order" appears with its own flag |
| Type `abc` as a quantity, or `2026-02-30` as the date, and save | The field is marked ("Enter a number, like 12.50" / "Enter the date as YYYY-MM-DD"); nothing is saved |

Also: a scanned or photographed invoice marks its weaker lines "Check: read with low confidence"; an invoice
for draft order B shows "The order is still a draft in Shopify"; `AuditEntry` has `invoice.file.read`,
`invoice.read`, `invoice.correct`, `invoice.decision` and `invoice.status` entries.

### Approve and dispute summary
Continue with the review above in the state where every difference has a decision (tape accepted, twine and
bubble wrap disputed, open differences 0). Save Kestrel Supply with an email address on the Suppliers page first.

| Do | Expected |
|---|---|
| Open the Home page before approving | "1 invoice is waiting for a check" (more if other invoices are not approved), with the file name linking to the review page, purchase order A, the upload day and "Ready to approve" ("Read the invoice" for an uploaded one, "Decide on the differences" for a read one) |
| On the review page with a difference still open | The "Approve" section says how many are still open; there is no approve button |
| With every difference decided | **Approve invoice** button, text "Nothing is changed in Shopify: accepted prices are written as unit costs in a separate step after approval" |
| "Unit costs to update in Shopify" | One row: Packing Tape, its SKU, A's cost and the accepted price (cost + 0.50), and "After you approve the invoice, you can write them to Shopify". Nothing changes in the admin |
| "Dispute summary for the supplier" | Subject "Invoice for purchase order <A's name>: disputed lines"; the text lists "1. Jute Twine Roll (SKU …): Billed for 6, 3 accepted. Overbilled: …" with "3 still missing" under it, "2. Bubble Wrap Roll: Billed 5, but not on the order…" with "Not ordered", then "Amount in dispute: …" |
| Press **Copy text** | "Copied"; pasting gives the subject, a blank line and the text |
| Press **Send from your email** | The mail app opens a new message to Kestrel Supply's email with that subject and text. Without a saved email the "To" field is empty and the page says so |
| Press **Approve invoice** | Banner "The invoice is approved"; the section reads "Approved on <today>…"; the decision buttons and the values form are read-only; the Invoices page shows "Approved" and no delete button; Home no longer lists it |
| Prisma Studio | `Invoice.approvedBy` is `user:<your staff id>`; `AuditEntry` has `invoice.approve` with the summary (accepted 1, disputed 2, amount in dispute, the cost change) |

### Update unit costs
Continue with the approved invoice above.

| Do | Expected |
|---|---|
| Open the review page | Section "Update unit costs in Shopify": Packing Tape, "Cost in Shopify now" (its current cost), "New cost" (the accepted price), "Will update", and the button **Update 1 cost in Shopify** |
| Press it | Banner "Updated 1 unit cost in Shopify."; the section reads "The accepted prices were written to Shopify as unit costs on <today>" |
| Shopify admin → Products → Packing Tape → Cost per item | The accepted price |
| Prisma Studio | `Invoice.costsUpdatedAt` is set; `AuditEntry` has `invoice.update_costs` with Packing Tape under `updated` (from the old cost to the new one) |
| Approve another invoice whose accepted price equals the item's cost now | The row says "Shopify already has this cost" and the button reads **Mark as done**; pressing it writes nothing |

Retention can't be waited for by hand. To see it, set one invoice's `status` to `approved` and its
`approvedAt` to a date more than 30 days ago in Prisma Studio, then reload the Invoices page: the row stays,
shows "file deleted on <today>", its file is gone from the folder and `AuditEntry` has `invoice.file.delete`.

## CSV downloads
Each list page has a download button. Open each file in a spreadsheet app and in a text editor.

| Page | Button | Expected file |
|---|---|---|
| Purchase orders | **Download all purchase orders (CSV)** | `purchase-orders-<today>.csv`, one row per line, newest order first: C's jar line (Not received, Not shipped 12), B's mailer box line (Draft), then A's tape (Received) and twine (Partial: Accepted 3, Rejected 1, In transit 2) lines. Unit cost is a number such as `2.50`; Currency has the code |
| Suppliers (with suppliers saved) | **Download CSV** | `suppliers-<today>.csv`: each saved supplier with email, lead time in days and other spellings joined with `; ` ("Kestrel Supply Inc." for Kestrel Supply). `Çınar Tekstil` shows its accents |
| Invoices (with an invoice uploaded) | **Download CSV** | `invoices-<today>.csv`: every invoice with its purchase order, file, status and upload day; the read values (number, date, amounts) once it has been read, empty before |

- With more than 20 purchase orders the file still has every order, not only the first page.
- Save a supplier named `=1+1`: the file shows `'=1+1` as text, and nothing is calculated.
- The text editor shows commas between cells and quotes around a name that has a comma, such as
  `"Smith, Jones"`.

## Reorder
Open **Reorder** in the app menu. Make a file `sales.csv` with these rows (synthetic numbers):

```
SKU,Units sold
<Packing Tape's SKU>,30
<Glass Jar 250 ml's SKU>,60
<Jute Twine Roll's SKU>,0
```

Upload it with "Days the file covers" 30 and "Days of stock to cover" 30, then **Suggest quantities**.

- The banner reads "Read 3 sales rows", then how many items have enough stock and how many have no sales in
  the file (every other tracked item).
- Only items with a suggestion above 0 are listed, grouped: saved suppliers first, then product vendors
  (marked "product vendor, not a saved supplier"), then "No supplier", each by name.
- Each row explains itself, e.g. "Sold 60 in 30 days (2.00 a day); needs 88 for 14 days' lead time (default)
  + 30 days' cover; has N available, N incoming, 12 on order → … units". Check the numbers against the item's
  stock in Shopify: Available is summed over locations, units in transit show as "(+N in transit)".
- Lead time: give the jar's supplier a lead time of 10 days on the Suppliers page and upload again: the row
  says "10 days (supplier)". Set the item's own lead time on the supplier's items page: "(item)" wins. With a
  pack size of 24 the suggestion is a multiple of 24 and the row says "rounded up to packs of 24".
- Type a quantity in one row, leave the others empty, and click **Download purchase order (CSV)**: the file
  `reorder-<supplier>-<today>.csv` has the columns SKU, Supplier SKU, Product, Quantity, Cost, your quantity
  on that row and the suggestion on the others. A row set to 0 is left out; all rows at 0 show "nothing to
  download". Typing `1.5` or `-1` shows the whole-number message.
- Not checked yet: whether Shopify's purchase order screen imports this file as it is. Note what it asks for.
- A file without a SKU or units column shows "The file needs a SKU column and a units sold column".
- A file over 5 MB, or days outside 1–365 (cover 0–365), shows its message and reads nothing from Shopify.

### Stock on order
The "On order" column, with the purchase orders above:

| Item | On order | Why |
|---|---|---|
| Packing Tape | 0 | A: all 10 accepted |
| Jute Twine Roll | 0 | A: 3 accepted, 1 rejected, 2 in transit (those 2 are in Shopify's incoming, not here) |
| Kraft Mailer Box Small | 0 | B is a draft: nothing ordered yet |
| Glass Jar 250 ml | 12, from C | C is ordered and has no transfer |

Then create a transfer on C for 5 jars and leave it as a draft: still 12. Mark it in transit: 7 (the 5 move to
Shopify's incoming). Each suggestion drops by the units on order, so the same stock isn't suggested twice.

## Uninstall and reinstall
- Sample webhooks, from a second terminal (the port is in the `npm run dev` output):

  ```bash
  npm run shopify -- app webhook trigger --no-input --topic app/uninstalled --api-version 2026-10 --delivery-method http --address http://localhost:<port>/webhooks/app/uninstalled
  ```

  For a compliance topic use `--topic customers/redact` and an address ending in `/webhooks/compliance`. The
  log line for a sample names the shop `shop.myshopify.com`, never contains a payload, and leaves the store's
  own rows in place.
- Uninstall under Settings → Apps. Shopify asks for a reason before the button works; any reason will do. The
  `app/uninstalled` webhook arrives within seconds, and afterwards `Shop`, `Supplier`, `SupplierAlias`,
  `SupplierItem`, `Invoice`, `InvoiceLine`, `AuditEntry` and `Session` have no rows for the store, and
  `uploads/invoices/<Shop id>/` is gone.
- **To install again, stop `npm run dev` and start it again.** The preview link only installs the app while a
  fresh start is preparing the preview; with the old process still running it leads to "There's no page at
  this address". After the restart the same link opens the app, with no install screen, and the Suppliers page
  starts empty.

## When something fails
Look in this order:

1. **The server log** (the `npm run dev` terminal).
   - `[shopify] could not read <what>: <ErrorType>: <message>` is written whenever a page shows a "couldn't be
     loaded" message. It names the query and Shopify's reason. `ShopifyAccessError` means a missing scope,
     `ShopifyGraphqlError` means Shopify rejected the query (the codes say why), and `ShopifyResponseError`
     means the response did not have the expected shape.
   - A stack trace is an unexpected error: a bug, not a Shopify refusal.
   - Each webhook writes one line with the topic, the shop, the webhook id and the outcome.
2. **The browser console of the app's frame**, for errors while rendering or submitting a form. The app runs
   in a frame from another address than the admin, and the console shows the admin's own messages unless told
   otherwise: in developer tools → Console, open the context menu at the top left (it says `top`) and choose
   the entry with the app's tunnel address. A tool that reads only the admin page's console sees none of the
   app's errors.
3. **The app database**: `npx prisma studio` opens it in the browser; any SQLite client on `prisma/dev.sqlite`
   does as well. `Supplier`, `SupplierAlias` and `AuditEntry` show what a form really saved. Every write has
   an audit row.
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
