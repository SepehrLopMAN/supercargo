// Files for the accuracy harness: each synthetic invoice rendered as the kinds of documents
// suppliers send (CSV exports, spreadsheets, PDFs in a few layouts, photos and scans), with the
// answer the reader should give. Built in code on every run, so no document is stored.

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { strToU8 } from "fflate";
import {
  csvOf,
  imagePdf,
  textPdf,
  xlsxOf,
} from "../invoice-reader/test-fixtures.ts";
import type { PdfText } from "../invoice-reader/test-fixtures.ts";
import type { InvoiceFileKind, LineField } from "../invoice-reader/types.ts";
import {
  expectedHeader,
  expectedLines,
  fullDescription,
  invoiceById,
} from "./invoices.ts";
import type {
  ExpectedHeader,
  ExpectedLine,
  SyntheticInvoice,
} from "./invoices.ts";

export interface Fixture {
  id: string;
  /** What kind of document it imitates, in words. */
  layout: string;
  kind: InvoiceFileKind;
  build(): Promise<Uint8Array>;
  expected: { header: ExpectedHeader; lines: ExpectedLine[] };
}

interface NumberStyle {
  decimal: "." | ",";
  thousands: boolean;
  /** Printed before every amount, e.g. "$". */
  symbol?: string;
}

const PLAIN: NumberStyle = { decimal: ".", thousands: false };

/** "1234.50" as printed: "1,234.50", "1.234,50" or "1234,50". */
export function formatAmount(value: string, style: NumberStyle): string {
  const [whole, fraction] = value.split(".");
  const groupSeparator = style.decimal === "." ? "," : ".";
  const grouped = style.thousands
    ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, groupSeparator)
    : whole;
  const number =
    fraction === undefined ? grouped : `${grouped}${style.decimal}${fraction}`;
  return `${style.symbol ?? ""}${number}`;
}

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export type DateStyle =
  "iso" | "dotted" | "day-month-name" | "month-name-day" | "us-slash";

/** An ISO date as printed: "2026-11-03", "03.11.2026", "3 Nov 2026" or "Nov 3, 2026". */
export function formatDate(iso: string, style: DateStyle): string {
  const [year, month, day] = iso.split("-");
  const name = MONTH_NAMES[Number(month) - 1];
  switch (style) {
    case "iso":
      return iso;
    case "dotted":
      return `${day}.${month}.${year}`;
    case "day-month-name":
      return `${Number(day)} ${name} ${year}`;
    case "month-name-day":
      return `${name} ${Number(day)}, ${year}`;
    case "us-slash":
      return `${month}/${day}/${year}`;
  }
}

function expectedFor(invoice: SyntheticInvoice, withSku: boolean) {
  return {
    header: expectedHeader(invoice),
    lines: expectedLines(invoice, { withSku }),
  };
}

interface TotalsLabels {
  subtotal: string;
  /** Null: the invoice's own tax label. */
  tax: string | null;
  shipping: string;
  total: string;
}

const STANDARD_TOTALS: TotalsLabels = {
  subtotal: "Subtotal",
  tax: null,
  shipping: "Shipping",
  total: "Total",
};

function totalsRows(
  invoice: SyntheticInvoice,
  style: NumberStyle,
  labels: TotalsLabels = STANDARD_TOTALS,
) {
  const rows: [string, string][] = [
    [labels.subtotal, formatAmount(invoice.subtotal, style)],
  ];
  if (invoice.tax !== null)
    rows.push([
      labels.tax ?? invoice.taxLabel,
      formatAmount(invoice.tax, style),
    ]);
  if (invoice.shipping !== null)
    rows.push([labels.shipping, formatAmount(invoice.shipping, style)]);
  rows.push([labels.total, formatAmount(invoice.total, style)]);
  return rows;
}

/** A spreadsheet export: header block, line table, totals under the amount column. */
function sheetRows(invoice: SyntheticInvoice, style: NumberStyle): string[][] {
  return [
    [invoice.supplier, "", "", "", ""],
    ["Invoice No", invoice.invoiceNumber, "", "", ""],
    ["Invoice Date", invoice.invoiceDate, "", "", ""],
    ["Currency", invoice.currency, "", "", ""],
    [],
    ["SKU", "Description", "Qty", "Unit Price", "Amount"],
    ...invoice.lines.map((line) => [
      line.supplierSku ?? "",
      fullDescription(line),
      line.quantity,
      formatAmount(line.unitPrice, style),
      formatAmount(line.lineTotal, style),
    ]),
    [],
    ...totalsRows(invoice, style).map(([label, value]) => [
      "",
      "",
      "",
      label,
      value,
    ]),
  ];
}

interface PdfColumn {
  field: LineField;
  label: string;
  x: number;
}

interface PdfLayout {
  columns: PdfColumn[];
  numberLabel: string;
  dateLabel: string;
  dateStyle: DateStyle;
  /** How the currency is stated above the table; null when only symbols show it. */
  currencyLine: ((currency: string) => string) | null;
  totals?: TotalsLabels;
  numbers: NumberStyle;
  /** Print `wrap` text on its own row under the description. */
  wrapDescriptions: boolean;
  totalsLabelX: number;
  totalsValueX: number;
  rowGap: number;
}

function lineValue(
  line: SyntheticInvoice["lines"][number],
  field: LineField,
  layout: PdfLayout,
): string {
  switch (field) {
    case "description":
      return layout.wrapDescriptions ? line.description : fullDescription(line);
    case "supplierSku":
      return line.supplierSku ?? "";
    case "quantity":
      return line.quantity;
    case "unitPrice":
      return formatAmount(line.unitPrice, layout.numbers);
    case "lineTotal":
      return formatAmount(line.lineTotal, layout.numbers);
  }
}

/** The invoice laid out on an A4 page, in PDF points with the baseline from the bottom. */
export function pageItems(
  invoice: SyntheticInvoice,
  layout: PdfLayout,
): PdfText[] {
  const items: PdfText[] = [
    { text: invoice.supplier, x: 40, y: 800 },
    { text: `${layout.numberLabel} ${invoice.invoiceNumber}`, x: 40, y: 780 },
    {
      text: `${layout.dateLabel} ${formatDate(invoice.invoiceDate, layout.dateStyle)}`,
      x: 40,
      y: 765,
    },
  ];
  if (layout.currencyLine) {
    items.push({ text: layout.currencyLine(invoice.currency), x: 40, y: 750 });
  }
  for (const column of layout.columns) {
    items.push({ text: column.label, x: column.x, y: 700 });
  }
  const description = layout.columns.find((c) => c.field === "description");
  let y = 700;
  for (const line of invoice.lines) {
    y -= layout.rowGap;
    for (const column of layout.columns) {
      items.push({
        text: lineValue(line, column.field, layout),
        x: column.x,
        y,
      });
    }
    if (layout.wrapDescriptions && line.wrap && description) {
      items.push({ text: line.wrap, x: description.x, y: y - 12 });
    }
  }
  y -= 50;
  for (const [label, value] of totalsRows(
    invoice,
    layout.numbers,
    layout.totals,
  )) {
    items.push(
      { text: label, x: layout.totalsLabelX, y },
      { text: value, x: layout.totalsValueX, y },
    );
    y -= 15;
  }
  return items;
}

const SKU_FIRST: PdfLayout = {
  columns: [
    { field: "supplierSku", label: "SKU", x: 40 },
    { field: "description", label: "Description", x: 110 },
    { field: "quantity", label: "Qty", x: 330 },
    { field: "unitPrice", label: "Unit Price", x: 400 },
    { field: "lineTotal", label: "Amount", x: 490 },
  ],
  numberLabel: "Invoice No:",
  dateLabel: "Date:",
  dateStyle: "dotted",
  currencyLine: (c) => `All amounts in ${c}`,
  numbers: PLAIN,
  wrapDescriptions: true,
  totalsLabelX: 400,
  totalsValueX: 490,
  rowGap: 30,
};

const DESCRIPTION_FIRST: PdfLayout = {
  columns: [
    { field: "description", label: "Item", x: 40 },
    { field: "supplierSku", label: "Item code", x: 250 },
    { field: "quantity", label: "Quantity", x: 340 },
    { field: "unitPrice", label: "Price", x: 410 },
    { field: "lineTotal", label: "Total", x: 490 },
  ],
  numberLabel: "Invoice #",
  dateLabel: "Invoice date:",
  dateStyle: "month-name-day",
  currencyLine: (c) => `Currency: ${c}`,
  numbers: PLAIN,
  wrapDescriptions: false,
  totalsLabelX: 410,
  totalsValueX: 490,
  rowGap: 20,
};

const NO_SKU_GROUPED: PdfLayout = {
  columns: [
    { field: "description", label: "Description", x: 40 },
    { field: "quantity", label: "Qty", x: 300 },
    { field: "unitPrice", label: "Unit price", x: 380 },
    { field: "lineTotal", label: "Line total", x: 480 },
  ],
  numberLabel: "Invoice number:",
  dateLabel: "Date:",
  dateStyle: "day-month-name",
  currencyLine: (c) => `Prices in ${c}`,
  numbers: { decimal: ".", thousands: true },
  wrapDescriptions: false,
  totalsLabelX: 380,
  totalsValueX: 480,
  rowGap: 20,
};

const COMMA_DECIMAL: PdfLayout = {
  ...SKU_FIRST,
  numberLabel: "Rechnung Nr.",
  dateLabel: "Datum:",
  currencyLine: (c) => `Währung: ${c}`,
  numbers: { decimal: ",", thousands: true },
  wrapDescriptions: false,
  rowGap: 22,
};

const SYMBOLS_US: PdfLayout = {
  ...DESCRIPTION_FIRST,
  numberLabel: "Invoice:",
  dateLabel: "Date",
  dateStyle: "us-slash",
  currencyLine: null,
  numbers: { decimal: ".", thousands: true, symbol: "$" },
  totals: {
    subtotal: "Net amount",
    tax: "Tax",
    shipping: "Freight",
    total: "Amount due",
  },
};

interface PictureOptions {
  /** Pixels per PDF point. */
  scale: number;
  ink: string;
  paper: string;
  /** Clockwise tilt in degrees, as a page fed in slightly crooked. */
  rotate: number;
}

const CLEAN: PictureOptions = {
  scale: 2,
  ink: "#000000",
  paper: "#ffffff",
  rotate: 0,
};

const FONT_FAMILY = "Accuracy Harness Sans";
let fontRegistered = false;

/**
 * Pictures are drawn in Liberation Sans (SIL OFL), which ships with pdfjs-dist, rather than
 * whatever the system has, so OCR sees the same pixels on every machine and the baseline holds
 * in CI.
 */
async function registerFont(): Promise<void> {
  if (fontRegistered) return;
  const { GlobalFonts } = await import("@napi-rs/canvas");
  const require = createRequire(import.meta.url);
  const path = join(
    dirname(require.resolve("pdfjs-dist/package.json")),
    "standard_fonts",
    "LiberationSans-Regular.ttf",
  );
  if (!GlobalFonts.registerFromPath(path, FONT_FAMILY)) {
    throw new Error(`Could not load the font at ${path}`);
  }
  fontRegistered = true;
}

/** A page drawn as a greyscale picture, like a photo or a scan. */
async function drawPage(items: PdfText[], picture: PictureOptions = CLEAN) {
  await registerFont();
  const { createCanvas } = await import("@napi-rs/canvas");
  const { scale } = picture;
  const width = Math.round(595 * scale);
  const height = Math.round(842 * scale);
  const canvas = createCanvas(width, height);
  const g = canvas.getContext("2d");
  g.fillStyle = picture.paper;
  g.fillRect(0, 0, width, height);
  if (picture.rotate !== 0) {
    g.translate(width / 2, height / 2);
    g.rotate((picture.rotate * Math.PI) / 180);
    g.translate(-width / 2, -height / 2);
  }
  g.fillStyle = picture.ink;
  g.font = `${12 * scale}px "${FONT_FAMILY}"`;
  for (const item of items) {
    g.fillText(item.text, item.x * scale, (842 - item.y) * scale);
  }
  return { canvas, width, height };
}

async function scannedPdf(
  items: PdfText[],
  picture: PictureOptions,
): Promise<Uint8Array> {
  const { canvas, width, height } = await drawPage(items, picture);
  const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = rgba[i * 4];
  return imagePdf(gray, width, height);
}

function csvFixture(
  id: string,
  invoiceId: string,
  delimiter: string,
  style: NumberStyle,
  layout: string,
): Fixture {
  const invoice = invoiceById(invoiceId);
  return {
    id,
    layout,
    kind: "csv",
    build: async () => strToU8(csvOf(sheetRows(invoice, style), delimiter)),
    expected: expectedFor(invoice, true),
  };
}

function pdfFixture(
  id: string,
  invoiceId: string,
  layout: PdfLayout,
  description: string,
  render: "text" | "scan" | "png" | "jpeg" = "text",
  picture: PictureOptions = CLEAN,
  jpegQuality = 85,
): Fixture {
  const invoice = invoiceById(invoiceId);
  const withSku = layout.columns.some((c) => c.field === "supplierSku");
  const items = () => pageItems(invoice, layout);
  const build = async (): Promise<Uint8Array> => {
    switch (render) {
      case "text":
        return textPdf(items());
      case "scan":
        return scannedPdf(items(), picture);
      case "png":
        return (await drawPage(items(), picture)).canvas.toBuffer("image/png");
      case "jpeg":
        return (await drawPage(items(), picture)).canvas.toBuffer(
          "image/jpeg",
          jpegQuality,
        );
    }
  };
  const kind: InvoiceFileKind =
    render === "png" ? "png" : render === "jpeg" ? "jpeg" : "pdf";
  return {
    id,
    layout: description,
    kind,
    build,
    expected: expectedFor(invoice, withSku),
  };
}

/** Every fixture the harness runs, in report order. */
export function accuracyFixtures(): Fixture[] {
  const usd = invoiceById("candles-usd");
  const gbp = invoiceById("textiles-gbp");
  return [
    csvFixture(
      "csv-comma",
      "jars-eur",
      ",",
      PLAIN,
      "CSV export, comma separated",
    ),
    csvFixture(
      "csv-semicolon-decimal-comma",
      "coffee-eur",
      ";",
      { decimal: ",", thousands: false },
      "CSV export, semicolons and decimal commas",
    ),
    {
      id: "xlsx-numbers",
      layout: "Spreadsheet with numeric cells",
      kind: "xlsx",
      build: async () => xlsxOf(sheetRows(usd, PLAIN)),
      expected: expectedFor(usd, true),
    },
    {
      id: "xlsx-inline-text",
      layout: "Spreadsheet with inline text cells",
      kind: "xlsx",
      build: async () => xlsxOf(sheetRows(gbp, PLAIN), { inlineStrings: true }),
      expected: expectedFor(gbp, true),
    },
    pdfFixture(
      "pdf-sku-first",
      "jars-eur",
      SKU_FIRST,
      "PDF, SKU column first, wrapped descriptions",
    ),
    pdfFixture(
      "pdf-description-first",
      "candles-usd",
      DESCRIPTION_FIRST,
      "PDF, description first, US date",
    ),
    pdfFixture(
      "pdf-no-sku-thousands",
      "textiles-gbp",
      NO_SKU_GROUPED,
      "PDF without SKU column, thousands separators",
    ),
    pdfFixture(
      "pdf-decimal-comma",
      "coffee-eur",
      COMMA_DECIMAL,
      "PDF, German labels, decimal commas",
    ),
    pdfFixture(
      "png-photo",
      "candles-usd",
      SKU_FIRST,
      "Image (PNG) of a printed invoice",
      "png",
    ),
    pdfFixture(
      "jpeg-photo",
      "jars-eur",
      DESCRIPTION_FIRST,
      "Image (JPEG) of a printed invoice",
      "jpeg",
    ),
    pdfFixture(
      "pdf-scan",
      "textiles-gbp",
      NO_SKU_GROUPED,
      "Scanned PDF without a text layer",
      "scan",
    ),
    // Harder cases: the baseline records what the reader gets wrong or leaves out here.
    pdfFixture(
      "pdf-symbols-us-date",
      "candles-usd",
      SYMBOLS_US,
      "PDF, currency only as symbols, day/month-ambiguous date, other totals labels",
    ),
    pdfFixture(
      "png-low-resolution",
      "coffee-eur",
      SKU_FIRST,
      "Image (PNG) at low resolution, grey ink on off-white paper",
      "png",
      { scale: 1, ink: "#555555", paper: "#eeeeea", rotate: 0 },
    ),
    pdfFixture(
      "jpeg-low-quality",
      "textiles-gbp",
      DESCRIPTION_FIRST,
      "Image (JPEG) heavily compressed",
      "jpeg",
      { scale: 1.5, ink: "#000000", paper: "#ffffff", rotate: 0 },
      30,
    ),
    pdfFixture(
      "pdf-scan-tilted",
      "candles-usd",
      SKU_FIRST,
      "Scanned PDF fed in 1.5 degrees crooked",
      "scan",
      { scale: 2, ink: "#000000", paper: "#ffffff", rotate: 1.5 },
    ),
  ];
}
