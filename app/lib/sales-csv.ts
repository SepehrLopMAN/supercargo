// Units sold per SKU, read from a CSV the merchant downloads from their sales report.
// Reading orders through the API needs the `read_orders` scope (protected customer data), which
// the app doesn't request; a file the merchant chooses to upload gives the same numbers.

import { parseCsv } from "./invoice-reader/csv.ts";

/** Header spellings, compared lower-case with spaces collapsed. */
const SKU_HEADERS = ["sku", "product variant sku", "variant sku", "lineitem sku", "item sku"];
const UNITS_HEADERS = [
  "units sold",
  "net items sold",
  "net quantity",
  "quantity sold",
  "items sold",
  "quantity",
  "lineitem quantity",
  "qty",
];

/** The largest unit count accepted on one row; bigger is a misread column. */
export const MAX_UNITS_PER_ROW = 10_000_000;

export type SalesResult =
  | {
      ok: true;
      /** Units sold per SKU key (see skuKey); rows with the same SKU are added up. */
      units: Map<string, number>;
      /** Rows used. */
      rows: number;
      /** Rows left out: no SKU, or a unit count that isn't a whole number. */
      skipped: number;
      truncated: boolean;
    }
  | { ok: false; error: string };

/** SKUs compare case-insensitively, without surrounding spaces. */
export function skuKey(sku: string): string {
  return sku.trim().toLowerCase();
}

function header(cell: string): string {
  return cell.trim().toLowerCase().replace(/\s+/g, " ");
}

/** A whole number of units, allowing a thousands separator ("1,204") and a ".0" ending. */
function units(cell: string): number | null {
  const text = cell.trim().replace(/[,\s](?=\d{3}\b)/g, "");
  const match = /^(-?\d+)(?:\.0+)?$/.exec(text);
  if (!match) return null;
  const n = Number(match[1]);
  return Number.isSafeInteger(n) && Math.abs(n) <= MAX_UNITS_PER_ROW ? n : null;
}

/**
 * Reads a sales CSV: the first row naming a SKU column and a units column is the header.
 * Returns units by SKU; negative rows (returns) reduce the total, and a total below 0 counts as 0.
 */
export function parseSalesCsv(text: string): SalesResult {
  const { rows, truncated } = parseCsv(text);
  let skuCol = -1;
  let unitsCol = -1;
  let start = -1;
  for (let r = 0; r < Math.min(rows.length, 20) && start < 0; r++) {
    const cells = rows[r].map(header);
    const s = cells.findIndex((c) => SKU_HEADERS.includes(c));
    const u = UNITS_HEADERS.map((h) => cells.indexOf(h)).find((i) => i >= 0) ?? -1;
    if (s >= 0 && u >= 0) {
      skuCol = s;
      unitsCol = u;
      start = r + 1;
    }
  }
  if (start < 0) {
    return {
      ok: false,
      error: "The file needs a SKU column and a units sold column (for example \"SKU\" and \"Units sold\")",
    };
  }
  const totals = new Map<string, number>();
  let used = 0;
  let skipped = 0;
  for (const row of rows.slice(start)) {
    if (row.every((cell) => cell.trim() === "")) continue;
    const sku = skuKey(row[skuCol] ?? "");
    const n = units(row[unitsCol] ?? "");
    if (sku === "" || n === null) {
      skipped++;
      continue;
    }
    totals.set(sku, (totals.get(sku) ?? 0) + n);
    used++;
  }
  for (const [sku, n] of totals) if (n < 0) totals.set(sku, 0);
  return { ok: true, units: totals, rows: used, skipped, truncated };
}
