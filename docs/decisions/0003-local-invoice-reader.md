# 0003 · Invoice reading runs locally by default

**Status:** accepted · 2026-11

## Decision
Invoices are read by a reader inside the app, built on free, open-source libraries, with no outside service
and no network request at run time:

- CSV and XLSX: cells read directly (`fflate` for the XLSX archive, our own CSV and XML parsing).
- PDF with a text layer: `pdfjs-dist` (Apache-2.0) gives the words with their positions.
- Scanned PDF and images: pages rendered with `@napi-rs/canvas` (MIT), words read with `tesseract.js`
  (Apache-2.0). The English language data is the npm package `@tesseract.js-data/eng`, so nothing is
  downloaded when a document is read.
- Whatever is not read with confidence stays empty, and the merchant fills it in on the review screen. Manual
  entry always works.

All readers implement one interface (`InvoiceReader` in `app/lib/invoice-reader/types.ts`). An AI reader is
an optional later implementation of that interface, never a requirement.

## Why
- No cost and no key: the MVP runs without paid services.
- Invoice documents never leave the app's server, which keeps the data-protection picture simple.
- Results are reproducible: the same file always gives the same fields, so the tests pin them.
- A reader only fills fields; `match()` (plain code) decides what is wrong, so a weaker reader means more
  manual entry, never a wrong decision taken silently.

## Alternatives considered
- **An AI model reading every document:** better on unusual layouts, but costs money per invoice, needs a
  key and sends documents to a third party. Kept as an optional implementation.
- **A hosted OCR service:** the same cost and data concerns, for less flexibility than an AI reader.
- **A full spreadsheet library (e.g. SheetJS, ExcelJS):** much larger than the three XLSX parts we read.

## Consequences
- Layout reading is heuristic: tables are found by their header labels in common spellings, rows by
  position. Unusual layouts fall back to manual entry. The accuracy harness (#59) measures this on synthetic
  invoices.
- OCR is English only for now; other languages need their data package added.
- `@napi-rs/canvas` is a native module with prebuilt binaries for common platforms; the hosting platform
  must be one of them. pdf.js needs Node 22.13 or newer.
- OCR takes about a second per page on a laptop and runs in the request for now; at most five pages are read.
