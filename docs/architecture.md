# Architecture

## Components
```
Shopify admin (browser)            App server (Node, React Router)            Outside
 └─ embedded app pages ──session──▶ routes: authenticate → load → lib → render
    (Polaris web components)        app/lib/: plain, tested business logic
                                    background jobs: invoice reading, emails ──▶ Claude API (reads documents)
                                    Prisma: SQLite in dev, Postgres later    ──▶ email service (PO emails)
                                    webhooks (HMAC): uninstall, compliance
                                    public supplier page (one-time token)   ◀── supplier
                         ──GraphQL──▶ Shopify Admin API 2026-10: products, inventory, purchase orders,
                                      transfers and shipments (received quantities), orders (sales counts)
```

## Data model
Ours (every table has `shopId`):

| Model | Key fields | Notes |
|---|---|---|
| Shop | domain, installedAt | One row per installed store |
| Supplier | name, email, leadTimeDays, matchNames | Shopify has no supplier emails; `matchNames` maps vendor and PO supplier spellings |
| SupplierItem | inventoryItemId, supplierSku, packSize, leadTimeOverride | |
| Invoice | invoiceNo, status, poId, model, costUsd | `model`/`costUsd` record which model read it and what it cost |
| InvoiceLine | qtyInvoiced, unitPrice, confidence, flag, poLineId | `flag`: none, qty, price, unmatched, low_confidence; set by code only |
| Dispatch | poId, status, eta, tokenHash, supplierNote, expiresAt | Only the token's hash is stored |
| ReorderRun / ReorderLine | coverDays; dailySales, onHand, incoming, suggestedQty, finalQty | The merchant's edit is kept next to the suggestion |
| AuditEntry | actor, action, before, after | Every write and approval |

Shopify's (read through the API, not copied): InventoryItem (sku, vendor, unitCost, stock per location),
PurchaseOrder and its line items (totalQuantity, unitCost, supplierSku), transfers → shipments → shipment
line items (acceptedQuantity, rejectedQuantity, unreceivedQuantity), orders (quantities for sales velocity).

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

## Flows
**Invoice check.** Upload invoice and pick the PO → job sends the document and a JSON schema to the Claude
API → validated lines come back → read PO lines and received quantities → `match()` pairs lines and sets
flags (plain code) → merchant resolves each flag → approve → unit cost written to Shopify → audit entry.
States: Uploaded → Reading → Matched | Needs review → Approved; Reading → Failed → retry. Nothing changes in
Shopify without approval, even on a perfect match.

**Supplier dispatch.** Merchant sends a PO → server reads it, creates a random token (hash stored, 30-day
expiry) → email with the link → supplier confirms, confirms with changes, or declines, with an ETA.
States: Sent → Opened → Confirmed | Changed | Declined; Sent → Overdue (3 days); Sent → Expired (30 days).

**Reorder.** Load stock per location, incoming, open PO quantities and 90 days of sales → per item:
`suggested = ceil(dailySales × (leadTime + coverDays) − (onHand + incoming))`, rounded up to the pack size,
never below 0 → grouped by supplier → merchant edits → CSV export for Shopify's PO import. No AI: arithmetic
is cheaper, explainable and testable.
