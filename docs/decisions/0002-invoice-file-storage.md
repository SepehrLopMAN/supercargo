# 0002 · Invoice files on local disk behind an interface

**Status:** accepted · 2026-11

## Decision
Uploaded invoice files are stored through a small `FileStorage` interface (`put`, `get`, `delete`,
`deleteShop`). The implementation in use is a folder on the server's disk (`INVOICE_STORAGE_DIR`, default
`uploads/invoices`). Files are kept only until 30 days after the invoice is approved; the extracted lines stay.

## Why
- No hosting or paid storage service is chosen yet. A folder works in development and on any host with a
  persistent disk, at no cost and with no outside service.
- Invoices are supplier documents with prices and sometimes personal names. Keeping them no longer than
  the check needs, and deleting them with the shop, limits what the app holds.
- Keys are made by the app (`<shopId>/<random id>`), never from file names, so a key can't escape the folder
  and all of a shop's files can be deleted at once on uninstall or `shop/redact`.

## Alternatives considered
- **Files in the database:** one store to back up, but large blobs in SQLite/Postgres and no cheap way to
  move to object storage later.
- **Object storage (S3 or similar):** the likely choice once the app is hosted, but it is a paid service and
  needs the owner's decision. It can implement `FileStorage` without changes to the callers.

## Consequences
- A host with an ephemeral disk needs a persistent volume, or a `FileStorage` for object storage, before
  invoices can be uploaded there.
- Retention runs inside the server (on page load and hourly), so it depends on the server running.
