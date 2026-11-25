// CSV files: decoding, delimiter detection and RFC 4180 parsing (quoted fields, doubled
// quotes, line breaks inside quotes).

export const MAX_CSV_ROWS = 10_000;
export const MAX_CSV_COLUMNS = 100;

/** UTF-8 (with or without a byte order mark), else Windows-1252, the usual spreadsheet export. */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
      bytes,
    );
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const DELIMITERS = [",", ";", "\t", "|"] as const;

/**
 * The delimiter that splits the first lines into the most fields, as long as it gives the same
 * count on most of them. A comma inside a quoted field does not count.
 */
export function detectDelimiter(text: string): string {
  const sample = text
    .split(/\r\n|\n|\r/)
    .slice(0, 20)
    .filter((line) => line.trim());
  let best: { delimiter: string; score: number } = { delimiter: ",", score: 0 };
  for (const delimiter of DELIMITERS) {
    const counts = sample.map((line) => countOutsideQuotes(line, delimiter));
    const frequent = mostFrequent(counts.filter((n) => n > 0));
    if (frequent === null) continue;
    const agreeing = counts.filter((n) => n === frequent).length;
    const score = agreeing * frequent;
    if (score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

function countOutsideQuotes(line: string, delimiter: string): number {
  let count = 0;
  let quoted = false;
  for (const char of line) {
    if (char === '"') quoted = !quoted;
    else if (char === delimiter && !quoted) count++;
  }
  return count;
}

function mostFrequent(values: number[]): number | null {
  const tally = new Map<number, number>();
  for (const v of values) tally.set(v, (tally.get(v) ?? 0) + 1);
  let best: number | null = null;
  let bestCount = 0;
  for (const [value, count] of tally) {
    if (
      count > bestCount ||
      (count === bestCount && best !== null && value > best)
    ) {
      best = value;
      bestCount = count;
    }
  }
  return best;
}

export interface ParsedCsv {
  rows: string[][];
  /** More rows or columns than the limits; the rest was dropped. */
  truncated: boolean;
}

/** Parses CSV text. Quotes follow RFC 4180; a stray quote inside an unquoted field is kept. */
export function parseCsv(
  text: string,
  delimiter = detectDelimiter(text),
): ParsedCsv {
  const input = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let truncated = false;
  let i = 0;

  const endField = () => {
    if (row.length < MAX_CSV_COLUMNS) row.push(field);
    else truncated = true;
    field = "";
  };
  const endRow = () => {
    endField();
    if (rows.length < MAX_CSV_ROWS) rows.push(row);
    else truncated = true;
    row = [];
  };

  while (i < input.length) {
    const char = input[i];
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else {
        field += char;
      }
      i++;
      continue;
    }
    if (char === '"' && field === "") {
      quoted = true;
    } else if (char === delimiter) {
      endField();
    } else if (char === "\r" || char === "\n") {
      endRow();
      if (char === "\r" && input[i + 1] === "\n") i++;
    } else {
      field += char;
    }
    i++;
    if (rows.length >= MAX_CSV_ROWS) {
      truncated = truncated || i < input.length;
      break;
    }
  }
  if (field !== "" || row.length > 0) endRow();
  return { rows, truncated };
}
