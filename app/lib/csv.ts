// CSV downloads of the app's lists (docs/roadmap.md, product principle 2). Plain text, no
// library: RFC 4180 quoting, CRLF line ends and a UTF-8 byte order mark so spreadsheet apps
// read accented names correctly.
//
// A text value that starts with =, +, -, @, a tab or a carriage return gets a leading
// apostrophe, so a spreadsheet shows it instead of running it as a formula (a supplier named
// "=HYPERLINK(...)" stays text). Plain numbers ("-2.50", 12) are left as they are: they can't
// be formulas, and escaping them would turn amounts into text.

export type CsvValue = string | number | null;

const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
const NEEDS_QUOTES = /[",\r\n]/;

/** One cell as written to the file. `null` is an empty cell. */
export function csvCell(value: CsvValue): string {
  if (value === null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw new Error("A CSV cell can't hold " + String(value));
    return String(value);
  }
  let text = value;
  if (FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`;
  return NEEDS_QUOTES.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The whole file: a header row, then one row per entry. Every row must match the header. */
export function toCsv(
  header: readonly string[],
  rows: readonly (readonly CsvValue[])[],
): string {
  const lines = [header, ...rows].map((row, i) => {
    if (row.length !== header.length) {
      throw new Error(
        `CSV row ${i} has ${row.length} cells, the header ${header.length}`,
      );
    }
    return row.map(csvCell).join(",");
  });
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

/** "purchase-orders-2026-11-28.csv": what the list is and the day it was downloaded (UTC). */
export function csvFileName(list: string, now: Date): string {
  return `${list}-${now.toISOString().slice(0, 10)}.csv`;
}

/** The download response. `fileName` comes from `csvFileName`, so it needs no escaping. */
export function csvResponse(csv: string, fileName: string): Response {
  if (!/^[a-z0-9-]+\.csv$/.test(fileName))
    throw new Error("Unexpected CSV file name");
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "Cache-Control": "no-store",
    },
  });
}
