// Turns the text of one cell into a value: an amount as a plain decimal string, a date as
// YYYY-MM-DD, a currency as an ISO 4217 code. Text only; no floating point is involved.

import { formatDecimal, parseDecimal } from "../decimal.ts";

export type DecimalSeparator = "." | ",";

const CURRENCY_SYMBOLS: [RegExp, string][] = [
  [/€/, "EUR"],
  [/£/, "GBP"],
  [/₺/, "TRY"],
  [/₹/, "INR"],
  [/US\$/i, "USD"],
  [/C\$|CA\$/i, "CAD"],
  [/A\$|AU\$/i, "AUD"],
];

// Codes recognised in invoice text. A three-letter word is only taken as a currency when it is
// on this list, so "BOX" or "PCS" never become one.
const CURRENCY_CODES = new Set([
  "AED",
  "AUD",
  "BGN",
  "BRL",
  "CAD",
  "CHF",
  "CNY",
  "CZK",
  "DKK",
  "EUR",
  "GBP",
  "HKD",
  "HUF",
  "IDR",
  "ILS",
  "INR",
  "ISK",
  "JPY",
  "KRW",
  "MXN",
  "MYR",
  "NOK",
  "NZD",
  "PHP",
  "PLN",
  "RON",
  "SAR",
  "SEK",
  "SGD",
  "THB",
  "TRY",
  "TWD",
  "USD",
  "ZAR",
]);

/** Spaces of every kind, including the narrow and non-breaking ones used as thousands marks. */
const SPACES = /[\s\u00a0\u2007\u2009\u202f]+/g;

/**
 * The decimal separator a document uses, from its number-like cells: "," when some amount ends
 * in a comma and two digits ("12,50", "1.234,50") and none ends in a dot and two digits.
 */
export function detectDecimalSeparator(
  texts: Iterable<string>,
): DecimalSeparator {
  let comma = 0;
  let dot = 0;
  for (const raw of texts) {
    const text = raw.replace(SPACES, "");
    if (/\d,\d{2}(?!\d)(?![.,]\d)/.test(text)) comma++;
    if (/\d\.\d{2}(?!\d)(?![.,]\d)/.test(text)) dot++;
  }
  return comma > 0 && dot === 0 ? "," : ".";
}

/**
 * "1,234.50", "1.234,50" (with separator ","), "$12.00", "12.00 EUR", "(5.00)", "5.00-",
 * "1'234.50" → a plain decimal string ("1234.5", "-5"). Null for anything that is not one
 * number, and for more than 6 decimal places.
 */
export function parseAmount(
  raw: string | null | undefined,
  separator: DecimalSeparator = ".",
): string | null {
  if (raw === null || raw === undefined) return null;
  let text = raw.replace(SPACES, "");
  if (!text) return null;

  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  text = stripCurrency(text);
  if (text.startsWith("-") || text.startsWith("\u2212")) {
    negative = !negative;
    text = stripCurrency(text.slice(1));
  } else if (text.endsWith("-")) {
    negative = !negative;
    text = stripCurrency(text.slice(0, -1));
  }
  if (!/^\d[\d.,']*$/.test(text) && !/^[.,]\d+$/.test(text)) return null;

  const thousands = separator === "." ? "," : ".";
  const parts = text.split(separator);
  if (parts.length > 2) return null;
  const [whole, fraction] = parts;
  const groups = whole.split(
    new RegExp(`[${thousands === "." ? "\\." : ","}']`),
  );
  if (groups.length > 1) {
    // Thousands marks must sit every three digits: "1,234,567", never "12,34".
    if (
      !/^\d{1,3}$/.test(groups[0]) ||
      !groups.slice(1).every((g) => /^\d{3}$/.test(g))
    ) {
      return null;
    }
  }
  const digits = groups.join("") || "0";
  if (fraction !== undefined && !/^\d+$/.test(fraction)) return null;
  const value = parseDecimal(
    fraction === undefined ? digits : `${digits}.${fraction}`,
  );
  if (value === null) return null;
  const plain = formatDecimal(value);
  return negative && plain !== "0" ? `-${plain}` : plain;
}

const SYMBOL_PREFIX = /^(?:US\$|C\$|CA\$|A\$|AU\$|[$€£¥₺₹])/i;
const SYMBOL_SUFFIX = /[$€£¥₺₹]$/;

/** Removes a currency symbol or a known ISO code before or after the number. */
function stripCurrency(text: string): string {
  let t = text.replace(SYMBOL_PREFIX, "").replace(SYMBOL_SUFFIX, "");
  const head = t.slice(0, 3).toUpperCase();
  if (CURRENCY_CODES.has(head)) t = t.slice(3);
  const tail = t.slice(-3).toUpperCase();
  if (t.length > 3 && CURRENCY_CODES.has(tail)) t = t.slice(0, -3);
  return t;
}

/** True when the text is one amount and nothing else. */
export function isAmount(
  text: string,
  separator: DecimalSeparator = ".",
): boolean {
  return parseAmount(text, separator) !== null;
}

/** The ISO 4217 code named or implied by a symbol in the text, or null. "$" alone is not enough. */
export function detectCurrency(text: string): string | null {
  for (const [pattern, code] of CURRENCY_SYMBOLS) {
    if (pattern.test(text)) return code;
  }
  for (const word of text.toUpperCase().split(/[^A-Z]+/)) {
    if (CURRENCY_CODES.has(word)) return word;
  }
  return null;
}

export type ParsedDate =
  { kind: "date"; iso: string } | { kind: "ambiguous" } | { kind: "none" };

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function isoDate(year: number, month: number, day: number): string | null {
  if (year < 1990 || year > 2100 || month < 1 || month > 12 || day < 1)
    return null;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > days) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function fullYear(text: string): number {
  const year = Number(text);
  return text.length === 2 ? 2000 + year : year;
}

/**
 * A date in the text: "2026-11-03", "03.11.2026", "3 Nov 2026", "Nov 3, 2026", "03/11/2026".
 * Slash or dash dates with day and month both 12 or less are ambiguous (US and European order
 * differ) and are not guessed.
 */
export function parseInvoiceDate(text: string): ParsedDate {
  const t = text.trim().toLowerCase();
  let m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return wrap(isoDate(Number(m[1]), Number(m[2]), Number(m[3])));

  m = /(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?!\d)/.exec(t);
  if (m) return wrap(isoDate(fullYear(m[3]), Number(m[2]), Number(m[1])));

  m = /(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})\.?,?[\s-]+(\d{4})/.exec(t);
  if (m && MONTHS[m[2].slice(0, m[2] === "sept" ? 4 : 3)]) {
    return wrap(isoDate(Number(m[3]), MONTHS[m[2].slice(0, 3)], Number(m[1])));
  }
  m = /([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/.exec(t);
  if (m && MONTHS[m[1].slice(0, 3)]) {
    return wrap(isoDate(Number(m[3]), MONTHS[m[1].slice(0, 3)], Number(m[2])));
  }

  m = /(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?!\d)/.exec(t);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const year = fullYear(m[3]);
    if (a > 12 && b <= 12) return wrap(isoDate(year, b, a));
    if (b > 12 && a <= 12) return wrap(isoDate(year, a, b));
    if (a === b) return wrap(isoDate(year, a, b));
    return { kind: "ambiguous" };
  }
  return { kind: "none" };
}

function wrap(iso: string | null): ParsedDate {
  return iso ? { kind: "date", iso } : { kind: "none" };
}
