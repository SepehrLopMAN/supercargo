// Reads invoice lines and header fields from rows of cells. Every reader ends here: CSV and
// XLSX give their cells directly, PDF text and OCR give cells grouped by position.
//
// Above the table header the rows are searched for the invoice number, date and currency.
// Under it, each row with an amount and a description or SKU is a line, until a totals row
// (subtotal, tax, shipping, total) ends the table.

import { findHeaderRow, headerLabelField } from "./columns.ts";
import {
  detectCurrency,
  detectDecimalSeparator,
  parseAmount,
  parseInvoiceDate,
} from "./values.ts";
import type { DecimalSeparator } from "./values.ts";
import { emptyHeader, emptyLine, LINE_FIELDS } from "./types.ts";
import type {
  ColumnMapping,
  DetectedColumns,
  HeaderField,
  ReadHeader,
  ReadLine,
  ReadWarning,
} from "./types.ts";

export interface Cell {
  text: string;
  /** 0–100. */
  confidence: number;
}

export interface TableOptions {
  /** The merchant's choice of columns, over the detected ones. */
  columns?: ColumnMapping;
  /**
   * Rows under the header with only a description are the rest of the line above. True for
   * text found by position, where a long description wraps onto the next row.
   */
  joinWrappedDescriptions?: boolean;
}

export interface TableResult {
  header: ReadHeader;
  lines: ReadLine[];
  columns: DetectedColumns | null;
  warnings: ReadWarning[];
}

/** Values under this confidence are reported as worth checking. */
export const LOW_CONFIDENCE = 80;
export const MAX_LINES = 2000;
/** Highest column count a spreadsheet is read with (see csv.ts and xlsx.ts). */
const MAX_COLUMNS = 100;

const AMOUNT_FIELDS = ["quantity", "unitPrice", "lineTotal"] as const;
const TOTAL_FIELDS = new Set<HeaderField>([
  "subtotal",
  "tax",
  "shipping",
  "total",
]);

function clean(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

interface LabelHit {
  field: HeaderField;
  /** Text after the label in the same cell, if any. */
  rest: string;
}

/**
 * A label at the start of a cell: "Invoice No: INV-1", "Total", "Invoice # 1001",
 * "Date 03.11.2026". The longest leading run of words (up to five) that names a field wins.
 */
export function cellLabel(text: string): LabelHit | null {
  const t = clean(text);
  if (!t) return null;
  const colon = t.indexOf(":");
  if (colon > 0) {
    const field = headerLabelField(t.slice(0, colon));
    if (field) return { field, rest: clean(t.slice(colon + 1)) };
  }
  const words = t.split(" ");
  for (let k = Math.min(5, words.length); k >= 1; k--) {
    // A label's last word carries no number ("Total 130.00" is the label "Total" and an
    // amount), except a rate such as "VAT 20%".
    const last = words[k - 1];
    if (k > 1 && /\d/.test(last) && !/%$/.test(last)) continue;
    const field = headerLabelField(words.slice(0, k).join(" "));
    if (field) {
      return {
        field,
        rest: clean(
          words
            .slice(k)
            .join(" ")
            .replace(/^[#:.\s]+/, ""),
        ),
      };
    }
  }
  return null;
}

/** The first non-empty cell after `index`. */
function nextValue(row: Cell[], index: number): Cell | null {
  for (let i = index + 1; i < row.length; i++) {
    if (clean(row[i].text)) return row[i];
  }
  return null;
}

/** The last cell of the row, after `index`, that is an amount. */
function lastAmount(
  row: Cell[],
  index: number,
  separator: DecimalSeparator,
): { value: string; confidence: number } | null {
  for (let i = row.length - 1; i > index; i--) {
    const value = parseAmount(row[i].text, separator);
    if (value !== null) return { value, confidence: row[i].confidence };
  }
  return null;
}

interface Context {
  header: ReadHeader;
  warnings: ReadWarning[];
  separator: DecimalSeparator;
}

function setHeader(
  ctx: Context,
  field: HeaderField,
  value: string,
  confidence: number,
) {
  if (ctx.header.values[field] !== null) return; // the first one found counts
  ctx.header.values[field] = value;
  ctx.header.confidence[field] = confidence;
}

/**
 * Reads the labelled fields of one row. Returns the totals fields it set, so a caller can
 * tell a totals row from a line.
 */
function readLabels(ctx: Context, row: Cell[], totals: boolean): HeaderField[] {
  const found: HeaderField[] = [];
  row.forEach((cell, index) => {
    const hit = cellLabel(cell.text);
    if (!hit) return;
    const isTotal = TOTAL_FIELDS.has(hit.field);
    if (isTotal !== totals) return;
    if (isTotal) {
      const inCell = parseAmount(hit.rest, ctx.separator);
      const amount =
        inCell !== null
          ? { value: inCell, confidence: cell.confidence }
          : lastAmount(row, index, ctx.separator);
      if (amount) {
        setHeader(ctx, hit.field, amount.value, amount.confidence);
        found.push(hit.field);
      }
      return;
    }
    const source = hit.rest
      ? { text: hit.rest, confidence: cell.confidence }
      : nextValue(row, index);
    if (!source) return;
    if (hit.field === "invoiceDate") {
      const date = parseInvoiceDate(source.text);
      if (date.kind === "date")
        setHeader(ctx, "invoiceDate", date.iso, source.confidence);
      else if (
        date.kind === "ambiguous" &&
        ctx.header.values.invoiceDate === null
      ) {
        addWarning(ctx.warnings, {
          code: "ambiguous_date",
          message: `The date "${clean(source.text)}" could be read day-first or month-first; enter it by hand.`,
        });
      }
    } else if (hit.field === "invoiceNumber") {
      const number = clean(source.text).replace(/^(no|nr|number|#)\.?\s*/i, "");
      if (/\d/.test(number) && number.length <= 64) {
        setHeader(ctx, "invoiceNumber", number, source.confidence);
      }
    }
  });
  return found;
}

function addWarning(warnings: ReadWarning[], warning: ReadWarning) {
  if (!warnings.some((w) => w.code === warning.code)) warnings.push(warning);
}

function lineFrom(
  row: Cell[],
  mapping: ColumnMapping,
  separator: DecimalSeparator,
): ReadLine {
  const line = emptyLine();
  const cell = (column: number | undefined) =>
    column === undefined ? null : (row[column] ?? null);
  for (const field of ["description", "supplierSku"] as const) {
    const c = cell(mapping[field]);
    const text = c ? clean(c.text) : "";
    if (text) {
      line.values[field] = text.slice(0, 500);
      line.confidence[field] = c?.confidence ?? 0;
    }
  }
  for (const field of AMOUNT_FIELDS) {
    const c = cell(mapping[field]);
    const value = c ? parseAmount(c.text, separator) : null;
    if (c && value !== null) {
      line.values[field] = value;
      line.confidence[field] = c.confidence;
    }
  }
  return line;
}

function hasAmount(line: ReadLine): boolean {
  return AMOUNT_FIELDS.some((field) => line.values[field] !== null);
}

/** Text in a mapped column other than the description: a row that is more than a wrap. */
function onlyDescription(row: Cell[], mapping: ColumnMapping): boolean {
  return row.every(
    (cell, column) => column === mapping.description || !clean(cell.text),
  );
}

/** Column choices that name a real field and a column number; anything else is dropped. */
export function validColumns(columns: unknown): ColumnMapping {
  const out: ColumnMapping = {};
  if (typeof columns !== "object" || columns === null) return out;
  for (const field of LINE_FIELDS) {
    const column: unknown = (columns as Record<string, unknown>)[field];
    if (
      typeof column === "number" &&
      Number.isInteger(column) &&
      column >= 0 &&
      column < MAX_COLUMNS
    ) {
      out[field] = column;
    }
  }
  return out;
}

export function readTable(
  rows: Cell[][],
  options: TableOptions = {},
): TableResult {
  const texts = rows.map((row) => row.map((cell) => cell.text));
  const ctx: Context = {
    header: emptyHeader(),
    warnings: [],
    separator: detectDecimalSeparator(texts.flat()),
  };

  const found = findHeaderRow(texts);
  const mapping: ColumnMapping = {
    ...(found?.mapping ?? {}),
    ...validColumns(options.columns),
  };
  const hasMapping = Object.keys(mapping).length > 0;
  const start = found ? found.row + 1 : hasMapping ? 0 : rows.length;
  const columns: DetectedColumns | null = found
    ? { mapping, headers: texts[found.row].map(clean) }
    : hasMapping
      ? { mapping, headers: [] }
      : null;

  for (let r = 0; r < start; r++) readLabels(ctx, rows[r], false);

  const lines: ReadLine[] = [];
  let ended = false;
  let skipped = 0;
  let truncated = false;
  let lastWasLine = false;
  for (let r = start; r < rows.length; r++) {
    const row = rows[r];
    if (!row.some((cell) => clean(cell.text))) {
      lastWasLine = false;
      continue;
    }
    const line = lineFrom(row, mapping, ctx.separator);
    if (
      line.values.quantity === null &&
      readLabels(ctx, row, true).length > 0
    ) {
      ended = true;
      lastWasLine = false;
      continue;
    }
    readLabels(ctx, row, false);
    if (ended) continue;
    const what =
      line.values.description !== null || line.values.supplierSku !== null;
    if (hasAmount(line) && what) {
      if (lines.length >= MAX_LINES) {
        truncated = true;
        continue;
      }
      lines.push(line);
      lastWasLine = true;
      continue;
    }
    const previous = lines.at(-1);
    if (
      options.joinWrappedDescriptions &&
      lastWasLine &&
      previous &&
      line.values.description !== null &&
      onlyDescription(row, mapping)
    ) {
      previous.values.description = clean(
        `${previous.values.description ?? ""} ${line.values.description}`,
      ).slice(0, 500);
      previous.confidence.description = Math.min(
        previous.confidence.description || 100,
        line.confidence.description,
      );
      continue;
    }
    skipped++;
    lastWasLine = false;
  }

  // Descriptions are left out: a product called "CAD drawing set" names no currency.
  const textColumns = new Set([mapping.description, mapping.supplierSku]);
  const currencyTexts = texts.flatMap((row, r) =>
    r < start ? row : row.filter((_, column) => !textColumns.has(column)),
  );
  for (const text of currencyTexts) {
    const currency = detectCurrency(text);
    if (currency) {
      ctx.header.values.currency = currency;
      ctx.header.confidence.currency = 90;
      break;
    }
  }

  if (!columns) {
    addWarning(ctx.warnings, {
      code: "no_table_found",
      message: "No line-item table header was found; enter the lines by hand.",
    });
  }
  if (skipped > 0 && columns) {
    addWarning(ctx.warnings, {
      code: "rows_skipped",
      message: `${skipped} row(s) under the table had no amount or no description and were left out.`,
    });
  }
  if (truncated) {
    addWarning(ctx.warnings, {
      code: "truncated",
      message: `Only the first ${MAX_LINES} lines were read.`,
    });
  }
  const lowLine = lines.some((line) =>
    Object.entries(line.values).some(
      ([field, value]) =>
        value !== null &&
        line.confidence[field as keyof typeof line.confidence] < LOW_CONFIDENCE,
    ),
  );
  const lowHeader = Object.entries(ctx.header.values).some(
    ([field, value]) =>
      value !== null &&
      ctx.header.confidence[field as keyof typeof ctx.header.confidence] <
        LOW_CONFIDENCE,
  );
  if (lowLine || lowHeader) {
    addWarning(ctx.warnings, {
      code: "low_confidence",
      message: "Some values were hard to read; check the highlighted ones.",
    });
  }

  return { header: ctx.header, lines, columns, warnings: ctx.warnings };
}

/** Rows of plain strings as cells of full confidence (spreadsheets). */
export function cellsOf(rows: string[][]): Cell[][] {
  return rows.map((row) => row.map((text) => ({ text, confidence: 100 })));
}
