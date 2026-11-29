// Showing money. Amounts stay decimal strings from Shopify to the screen: nothing here parses
// one into a floating-point number.

import type { Money } from "./shopify/client.ts";

const PLAIN_DECIMAL = /^(-?)(\d+)(?:\.(\d+))?$/;

// ISO 4217 minor units. Kept as a table, not read from Intl: the runtime's data gives 0
// decimals for currencies that are written with 2 (HUF, IDR, COP, PKR), and it changes
// between Node versions.
const NO_DECIMALS = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "ISK",
  "JPY",
  "KMF",
  "KRW",
  "PYG",
  "RWF",
  "UGX",
  "UYI",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF",
]);
const THREE_DECIMALS = new Set([
  "BHD",
  "IQD",
  "JOD",
  "KWD",
  "LYD",
  "OMR",
  "TND",
]);

/** Decimal places of a currency's smallest unit: 2 for most, 0 for JPY, 3 for KWD. */
export function minorUnitDigits(currencyCode: string): number {
  const code = currencyCode.toUpperCase();
  if (NO_DECIMALS.has(code)) return 0;
  if (THREE_DECIMALS.has(code)) return 3;
  return 2;
}

/**
 * "1.20 AMD" from `{ amount: "1.2", currencyCode: "AMD" }`.
 *
 * Shopify sends amounts without padding ("1.2", "30.0"). This pads the decimals to the
 * currency's smallest unit and drops zeros beyond it. Digits that carry value are never cut:
 * a unit cost of "0.455" stays "0.455". An amount that is not a plain decimal is shown as sent.
 */
export function formatMoney(money: Money): string {
  return `${formatAmount(money)} ${money.currencyCode}`;
}

/** The number part of `formatMoney`: "1.20" from `{ amount: "1.2", currencyCode: "AMD" }`. */
export function formatAmount(money: Money): string {
  const match = PLAIN_DECIMAL.exec(money.amount);
  if (!match) return money.amount;
  const [, sign, whole, fraction = ""] = match;
  const decimals = fraction
    .replace(/0+$/, "")
    .padEnd(minorUnitDigits(money.currencyCode), "0");
  const number = decimals === "" ? whole : `${whole}.${decimals}`;
  return `${sign}${number}`;
}
