# 0004 · Reorder reads sales from a file the merchant uploads

## Decision
The Reorder page takes units sold per SKU from a CSV the merchant uploads (for example the sales by product
variant report exported from Shopify Analytics). The app does not request `read_orders`.

## Reasoning
- Sales counts through the API come from the Order object, which needs `read_orders` and is protected customer
  data: it needs Shopify's protected-data review before a listing and widens what the app can see.
- A file gives the same numbers for the suggestion, keeps the scopes as they are, and the merchant chooses the
  period. The file is read for the request only and is not stored.

## Alternatives
- `read_orders` and 90 days of orders read per visit: automatic, but a new scope, the protected-data review,
  and many API calls per visit for a busy store.
- Typing units sold per item: no file, but slow for more than a few items.

## Risks and open points
- The merchant has to export and upload the file each time; a report with other column names is refused with a
  message (the accepted spellings are in `app/lib/sales-csv.ts`).
- The exported purchase order CSV uses SKU, Supplier SKU, Product, Quantity and Cost. Whether Shopify's purchase
  order screen imports it as it is has not been checked on a development store.
- Moving to `read_orders` later only changes where the units come from; the suggestion code stays.
