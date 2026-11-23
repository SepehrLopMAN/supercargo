// Exact decimal arithmetic for money and quantities read from invoices.
//
// Amounts are kept as decimal strings everywhere else in the app (see money.ts). Comparing an
// invoice with an order needs sums and products, so this module turns a plain decimal string
// into an integer count of millionths (a bigint) and back. No floating point is involved, so
// 0.1 + 0.2 is 0.3 and 3 × 2.55 is 7.65.

/** Fixed number of decimal places kept in a calculation. Inputs with more are rejected. */
export const DECIMAL_PLACES = 6;
const SCALE = 10n ** BigInt(DECIMAL_PLACES);

/** A decimal as an integer number of millionths. */
export type Decimal = bigint & { readonly __decimal: unique symbol };

const PLAIN = /^([-+]?)(\d+)(?:\.(\d*))?$|^([-+]?)\.(\d+)$/;

/**
 * Parses "12", "12.5", "-0.455", ".5" or "1,234.50" (thousands commas are dropped).
 * Returns null for anything else, including more than DECIMAL_PLACES decimals.
 */
export function parseDecimal(text: string | null | undefined): Decimal | null {
  if (text === null || text === undefined) return null;
  const cleaned = text.trim().replace(/,(?=\d{3}(\D|$))/g, "");
  const match = PLAIN.exec(cleaned);
  if (!match) return null;
  const sign = match[1] ?? match[4] ?? "";
  const whole = match[2] ?? "0";
  const fraction = match[3] ?? match[5] ?? "";
  if (fraction.length > DECIMAL_PLACES) return null;
  const value =
    BigInt(whole) * SCALE + BigInt(fraction.padEnd(DECIMAL_PLACES, "0") || "0");
  return (sign === "-" ? -value : value) as Decimal;
}

export function fromInteger(n: number): Decimal {
  if (!Number.isSafeInteger(n)) throw new RangeError(`Not an integer: ${n}`);
  return (BigInt(n) * SCALE) as Decimal;
}

export const ZERO = 0n as Decimal;

export function add(...values: Decimal[]): Decimal {
  return values.reduce((sum, v) => sum + v, 0n) as Decimal;
}

export function sub(a: Decimal, b: Decimal): Decimal {
  return (a - b) as Decimal;
}

/** a × b, rounded half away from zero to DECIMAL_PLACES. */
export function mul(a: Decimal, b: Decimal): Decimal {
  const product = a * b;
  const negative = product < 0n;
  const abs = negative ? -product : product;
  const rounded = (abs + SCALE / 2n) / SCALE;
  return (negative ? -rounded : rounded) as Decimal;
}

/** a ÷ b, rounded half away from zero to DECIMAL_PLACES. Throws when b is zero. */
export function div(a: Decimal, b: Decimal): Decimal {
  if (b === 0n) throw new RangeError("Division by zero");
  const negative = a < 0n !== b < 0n;
  const n = (a < 0n ? -a : a) * SCALE;
  const d = b < 0n ? -b : b;
  const rounded = (2n * n + d) / (2n * d);
  return (negative ? -rounded : rounded) as Decimal;
}

export function abs(a: Decimal): Decimal {
  return (a < 0n ? -a : a) as Decimal;
}

export function compare(a: Decimal, b: Decimal): -1 | 0 | 1 {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Half of the smallest unit with `digits` decimal places: 0.005 for 2, 0.5 for 0. */
export function halfUnit(digits: number): Decimal {
  if (!Number.isInteger(digits) || digits < 0 || digits >= DECIMAL_PLACES) {
    throw new RangeError(`Unsupported number of digits: ${digits}`);
  }
  return (SCALE / 10n ** BigInt(digits) / 2n) as Decimal;
}

/** True when a and b differ by no more than `tolerance`. */
export function near(a: Decimal, b: Decimal, tolerance: Decimal): boolean {
  return abs(sub(a, b)) <= tolerance;
}

/** "7.65", "-0.455", "12": trailing zeros dropped, never an exponent. */
export function formatDecimal(value: Decimal): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / SCALE;
  const fraction = (abs % SCALE)
    .toString()
    .padStart(DECIMAL_PLACES, "0")
    .replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}
