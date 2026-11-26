# Invoice reader accuracy

Measured by `npm run invoice:accuracy` on synthetic invoices generated in code
(`app/lib/invoice-accuracy/`); no real documents. `npm test` fails when a change makes any
invoice read worse than the baseline in `invoice-accuracy-baseline.json` (fewer correct
values or lines, or more wrong values). After an improvement, save a new baseline with
`npm run invoice:accuracy -- --write` and commit both files. Times depend on the machine
and are not part of the check.

Reader: **local** · 15 synthetic invoices · cost per invoice: $0

Values correct: 391 of 438 (89.2%), wrong: 7, missing: 40. Lines fully correct: 61 of 70 (87.1%). Average time per invoice: 328 ms.

### Per invoice

| Fixture | Document | Read as | Values correct | Wrong | Missing | Lines correct | Time (ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| csv-comma | CSV export, comma separated | csv | 22/22 | 0 | 0 | 3/3 | 5 |
| csv-semicolon-decimal-comma | CSV export, semicolons and decimal commas | csv | 27/27 | 0 | 0 | 4/4 | 1 |
| xlsx-numbers | Spreadsheet with numeric cells | xlsx | 31/31 | 0 | 0 | 5/5 | 3 |
| xlsx-inline-text | Spreadsheet with inline text cells | xlsx | 37/37 | 0 | 0 | 6/6 | 1 |
| pdf-sku-first | PDF, SKU column first, wrapped descriptions | pdf_text | 22/22 | 0 | 0 | 3/3 | 134 |
| pdf-description-first | PDF, description first, US date | pdf_text | 31/31 | 0 | 0 | 5/5 | 8 |
| pdf-no-sku-thousands | PDF without SKU column, thousands separators | pdf_text | 31/31 | 0 | 0 | 6/6 | 7 |
| pdf-decimal-comma | PDF, German labels, decimal commas | pdf_text | 27/27 | 0 | 0 | 4/4 | 4 |
| png-photo | Image (PNG) of a printed invoice | ocr | 31/31 | 0 | 0 | 5/5 | 790 |
| jpeg-photo | Image (JPEG) of a printed invoice | ocr | 22/22 | 0 | 0 | 3/3 | 599 |
| pdf-scan | Scanned PDF without a text layer | ocr | 31/31 | 0 | 0 | 6/6 | 1199 |
| pdf-symbols-us-date | PDF, currency only as symbols, day/month-ambiguous date, other totals labels | pdf_text | 28/31 | 0 | 3 | 5/5 | 6 |
| png-low-resolution | Image (PNG) at low resolution, grey ink on off-white paper | ocr | 11/27 | 7 | 9 | 0/4 | 431 |
| jpeg-low-quality | Image (JPEG) heavily compressed | ocr | 37/37 | 0 | 0 | 6/6 | 587 |
| pdf-scan-tilted | Scanned PDF fed in 1.5 degrees crooked | ocr | 3/31 | 0 | 28 | 0/5 | 1152 |

### Per field

| Field | Expected | Found | Correct | Wrong | Missing | Accuracy |
| --- | --- | --- | --- | --- | --- | --- |
| invoiceNumber | 15 | 15 | 15 | 0 | 0 | 100% |
| invoiceDate | 15 | 14 | 14 | 0 | 1 | 93.3% |
| currency | 15 | 14 | 14 | 0 | 1 | 93.3% |
| subtotal | 15 | 13 | 13 | 0 | 2 | 86.6% |
| tax | 15 | 13 | 13 | 0 | 2 | 86.6% |
| shipping | 10 | 10 | 9 | 1 | 0 | 90% |
| total | 15 | 14 | 14 | 0 | 1 | 93.3% |
| line description | 70 | 65 | 63 | 2 | 5 | 90% |
| line supplierSku | 58 | 53 | 49 | 4 | 5 | 84.4% |
| line quantity | 70 | 61 | 61 | 0 | 9 | 87.1% |
| line unitPrice | 70 | 61 | 61 | 0 | 9 | 87.1% |
| line lineTotal | 70 | 65 | 65 | 0 | 5 | 92.8% |
