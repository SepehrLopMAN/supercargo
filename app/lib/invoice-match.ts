// Compares a supplier invoice with the purchase order it bills. Pure function, no I/O.
//
// Invoice lines are paired with order lines in three steps, each used only for what the step
// before could not pair: the supplier's SKU, then the item's own SKU, then the description
// against the item's title. A step pairs a line only when exactly one unpaired order line fits,
// so a guess never hides a difference. Every paired line is then checked for price, quantity
// and arithmetic, and the invoice as a whole for currency and totals.
//
// All amounts are decimal strings in and out; the arithmetic is exact (decimal.ts).

import {
  add,
  compare,
  div,
  formatDecimal,
  fromInteger,
  halfUnit,
  mul,
  near,
  parseDecimal,
  sub,
  ZERO,
} from "./decimal.ts";
import type { Decimal } from "./decimal.ts";
import { minorUnitDigits } from "./money.ts";
import type { LineReceiving, OrderReceiving } from "./receiving.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";

export interface InvoiceLineInput {
  /** Stable within the invoice, so a result can point back at the line. */
  id: string;
  description: string | null;
  supplierSku: string | null;
  /** Decimal strings as read from the document; null when the reader could not read them. */
  quantity: string | null;
  unitPrice: string | null;
  lineTotal: string | null;
}

export interface InvoiceInput {
  /** ISO 4217 code, or null when the document does not say. */
  currency: string | null;
  lines: InvoiceLineInput[];
  subtotal: string | null;
  tax: string | null;
  shipping: string | null;
  total: string | null;
}

export interface MatchOptions {
  /**
   * Supplier SKUs the merchant saved for an item (by inventory item ID). Used in the first
   * pairing step next to the SKU on the order line, which Shopify often fills with the item's
   * own SKU.
   */
  savedSupplierSkus?: ReadonlyMap<string, string>;
}

export type PairedBy = "supplier_sku" | "sku" | "description";

export type LineFlag =
  /** The invoice's unit price differs from the order's unit cost. */
  | { kind: "price_differs"; invoiced: string; ordered: string; difference: string }
  /** More units billed than were accepted on arrival (includes units not yet received). */
  | { kind: "more_than_accepted"; invoiced: string; accepted: number }
  /** More units billed than were ordered. */
  | { kind: "more_than_ordered"; invoiced: string; ordered: number }
  /** Fewer units billed than were accepted: the supplier may bill the rest later. */
  | { kind: "less_than_accepted"; invoiced: string; accepted: number }
  /** The line total is not quantity × unit price. */
  | { kind: "line_total_wrong"; stated: string; calculated: string }
  /** A value the check needs could not be read; the merchant has to fill it in. */
  | { kind: "missing_value"; field: "quantity" | "unitPrice" }
  /** The order line has no unit cost, so the price cannot be checked. */
  | { kind: "no_order_cost" };

export type InvoiceFlag =
  | { kind: "currency_differs"; invoice: string; order: string }
  /** The order is still a draft: nothing was ordered from the supplier yet. */
  | { kind: "order_is_draft" }
  /** The line amounts don't add up to the stated subtotal. */
  | { kind: "lines_do_not_add_up"; stated: string; calculated: string }
  /** Subtotal + tax + shipping is not the stated total. */
  | { kind: "total_does_not_add_up"; stated: string; calculated: string };

export interface MatchedLine {
  invoiceLine: InvoiceLineInput;
  orderLine: LineReceiving;
  pairedBy: PairedBy;
  flags: LineFlag[];
  /** What the line bills: the stated total, else quantity × unit price. Null if unknown. */
  invoicedAmount: string | null;
  /** Accepted units at the order's unit cost. Null when the order line has no cost. */
  expectedAmount: string | null;
}

export interface MatchResult {
  matched: MatchedLine[];
  /** Invoice lines that fit no order line: billed but not ordered, or not recognised. */
  notOnOrder: { invoiceLine: InvoiceLineInput; invoicedAmount: string | null }[];
  /** Order lines no invoice line was paired with. Normal for a partial invoice. */
  notInvoiced: LineReceiving[];
  flags: InvoiceFlag[];
  /** The tolerance used for money comparisons: half the currency's smallest unit. */
  tolerance: string;
}

/** "AC-1", "ac 1" and "AC1" are the same code. */
export function normaliseSku(sku: string | null | undefined): string {
  return (sku ?? "").toLowerCase().replace(/[\s\-_./]/g, "");
}

/** Lower case words, punctuation dropped: "Glass Jar – 250ml!" → ["glass", "jar", "250ml"]. */
export function descriptionWords(text: string | null | undefined): string[] {
  return (text ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/ı/g, "i") // Turkish dotless i has no decomposition to strip
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "");
}

type Key = (line: LineReceiving) => string[];

/**
 * Pairs each still-unpaired invoice line with the single unpaired order line whose keys
 * contain the invoice line's key. Lines with an empty key, or with two or more candidates,
 * are left for the next step.
 */
function pairStep(
  invoiceLines: InvoiceLineInput[],
  orderLines: LineReceiving[],
  invoiceKey: (line: InvoiceLineInput) => string,
  orderKeys: Key,
  pairedBy: PairedBy,
  out: Map<string, { orderLine: LineReceiving; pairedBy: PairedBy }>,
  usedOrderLines: Set<LineReceiving>,
): void {
  // Count every invoice key first: two invoice lines with the same key would both claim the
  // same order line, so neither is paired by this step.
  const keyCounts = new Map<string, number>();
  for (const line of invoiceLines) {
    if (out.has(line.id)) continue;
    const key = invoiceKey(line);
    if (key !== "") keyCounts.set(key, (keyCounts.get(key) ?? 0) + 1);
  }
  for (const line of invoiceLines) {
    if (out.has(line.id)) continue;
    const key = invoiceKey(line);
    if (key === "" || keyCounts.get(key) !== 1) continue;
    const candidates = orderLines.filter(
      (o) => !usedOrderLines.has(o) && orderKeys(o).includes(key),
    );
    if (candidates.length !== 1) continue;
    out.set(line.id, { orderLine: candidates[0], pairedBy });
    usedOrderLines.add(candidates[0]);
  }
}

function describesItem(description: string[], orderLine: LineReceiving): boolean {
  const title = descriptionWords(
    [orderLine.line.title, orderLine.line.variantTitle].filter(Boolean).join(" "),
  );
  if (title.length === 0 || description.length === 0) return false;
  const words = new Set(description);
  return title.every((w) => words.has(w));
}

function lineFlags(
  line: InvoiceLineInput,
  orderLine: LineReceiving,
  orderDraft: boolean,
  tolerance: Decimal,
): { flags: LineFlag[]; invoiced: Decimal | null; expected: Decimal | null } {
  const flags: LineFlag[] = [];
  const quantity = parseDecimal(line.quantity);
  const unitPrice = parseDecimal(line.unitPrice);
  const lineTotal = parseDecimal(line.lineTotal);
  const cost = parseDecimal(orderLine.line.unitCost?.amount);

  if (quantity === null) flags.push({ kind: "missing_value", field: "quantity" });
  if (unitPrice === null && lineTotal === null) {
    flags.push({ kind: "missing_value", field: "unitPrice" });
  }

  // The unit price: stated, or worked out from the total when only that was printed.
  let price = unitPrice;
  if (price === null && lineTotal !== null && quantity !== null && quantity !== ZERO) {
    price = div(lineTotal, quantity);
  }

  if (cost === null) {
    flags.push({ kind: "no_order_cost" });
  } else if (price !== null && !near(price, cost, tolerance)) {
    flags.push({
      kind: "price_differs",
      invoiced: formatDecimal(price),
      ordered: formatDecimal(cost),
      difference: formatDecimal(sub(price, cost)),
    });
  }

  if (quantity !== null) {
    const accepted = fromInteger(orderLine.accepted);
    const ordered = fromInteger(orderLine.ordered);
    const shown = formatDecimal(quantity);
    if (compare(quantity, ordered) > 0) {
      flags.push({ kind: "more_than_ordered", invoiced: shown, ordered: orderLine.ordered });
    }
    if (!orderDraft && compare(quantity, accepted) > 0) {
      flags.push({ kind: "more_than_accepted", invoiced: shown, accepted: orderLine.accepted });
    } else if (!orderDraft && compare(quantity, accepted) < 0) {
      flags.push({ kind: "less_than_accepted", invoiced: shown, accepted: orderLine.accepted });
    }
  }

  const calculated = quantity !== null && unitPrice !== null ? mul(quantity, unitPrice) : null;
  if (calculated !== null && lineTotal !== null && !near(calculated, lineTotal, tolerance)) {
    flags.push({
      kind: "line_total_wrong",
      stated: formatDecimal(lineTotal),
      calculated: formatDecimal(calculated),
    });
  }

  return {
    flags,
    invoiced: lineTotal ?? calculated,
    expected: cost === null ? null : mul(fromInteger(orderLine.accepted), cost),
  };
}

function invoicedAmount(line: InvoiceLineInput): Decimal | null {
  const total = parseDecimal(line.lineTotal);
  if (total !== null) return total;
  const quantity = parseDecimal(line.quantity);
  const price = parseDecimal(line.unitPrice);
  return quantity !== null && price !== null ? mul(quantity, price) : null;
}

/**
 * Compares `invoice` with `order`. `receiving` is deriveReceiving()'s result for the same
 * order; its lines carry the accepted quantities.
 */
export function matchInvoice(
  invoice: InvoiceInput,
  order: PurchaseOrder,
  receiving: OrderReceiving,
  options: MatchOptions = {},
): MatchResult {
  // A blank currency from the reader means the document didn't say.
  const invoiceCurrency = invoice.currency?.trim().toUpperCase() || null;
  const currency = invoiceCurrency ?? order.currency.toUpperCase();
  const tolerance = halfUnit(minorUnitDigits(currency));
  const orderDraft = order.status === "DRAFT";
  const saved = options.savedSupplierSkus ?? new Map<string, string>();

  const paired = new Map<string, { orderLine: LineReceiving; pairedBy: PairedBy }>();
  const used = new Set<LineReceiving>();
  const orderLines = receiving.lines;

  pairStep(
    invoice.lines,
    orderLines,
    (l) => normaliseSku(l.supplierSku),
    (o) =>
      [
        normaliseSku(o.line.supplierSku),
        normaliseSku(o.line.inventoryItemId ? saved.get(o.line.inventoryItemId) : null),
      ].filter((k) => k !== ""),
    "supplier_sku",
    paired,
    used,
  );
  pairStep(
    invoice.lines,
    orderLines,
    (l) => normaliseSku(l.supplierSku),
    (o) => [normaliseSku(o.line.sku)].filter((k) => k !== ""),
    "sku",
    paired,
    used,
  );
  for (const line of invoice.lines) {
    if (paired.has(line.id)) continue;
    const words = descriptionWords(line.description);
    const candidates = orderLines.filter((o) => !used.has(o) && describesItem(words, o));
    if (candidates.length !== 1) continue;
    // Another unpaired invoice line describing the same item makes the pairing a guess.
    const rivals = invoice.lines.filter(
      (other) =>
        other !== line &&
        !paired.has(other.id) &&
        describesItem(descriptionWords(other.description), candidates[0]),
    );
    if (rivals.length > 0) continue;
    paired.set(line.id, { orderLine: candidates[0], pairedBy: "description" });
    used.add(candidates[0]);
  }

  const matched: MatchedLine[] = [];
  const notOnOrder: MatchResult["notOnOrder"] = [];
  const amounts: Decimal[] = [];
  let amountsComplete = true;

  for (const line of invoice.lines) {
    const pair = paired.get(line.id);
    if (!pair) {
      const amount = invoicedAmount(line);
      if (amount === null) amountsComplete = false;
      else amounts.push(amount);
      notOnOrder.push({ invoiceLine: line, invoicedAmount: amount === null ? null : formatDecimal(amount) });
      continue;
    }
    const { flags, invoiced, expected } = lineFlags(line, pair.orderLine, orderDraft, tolerance);
    if (invoiced === null) amountsComplete = false;
    else amounts.push(invoiced);
    matched.push({
      invoiceLine: line,
      orderLine: pair.orderLine,
      pairedBy: pair.pairedBy,
      flags,
      invoicedAmount: invoiced === null ? null : formatDecimal(invoiced),
      expectedAmount: expected === null ? null : formatDecimal(expected),
    });
  }

  const flags: InvoiceFlag[] = [];
  if (invoiceCurrency && invoiceCurrency !== order.currency.toUpperCase()) {
    flags.push({
      kind: "currency_differs",
      invoice: invoiceCurrency,
      order: order.currency.toUpperCase(),
    });
  }
  if (orderDraft) flags.push({ kind: "order_is_draft" });

  const subtotal = parseDecimal(invoice.subtotal);
  if (subtotal !== null && amountsComplete) {
    const sum = add(...amounts);
    if (!near(sum, subtotal, tolerance)) {
      flags.push({
        kind: "lines_do_not_add_up",
        stated: formatDecimal(subtotal),
        calculated: formatDecimal(sum),
      });
    }
  }

  const total = parseDecimal(invoice.total);
  if (total !== null && subtotal !== null) {
    const calculated = add(
      subtotal,
      parseDecimal(invoice.tax) ?? ZERO,
      parseDecimal(invoice.shipping) ?? ZERO,
    );
    if (!near(calculated, total, tolerance)) {
      flags.push({
        kind: "total_does_not_add_up",
        stated: formatDecimal(total),
        calculated: formatDecimal(calculated),
      });
    }
  }

  return {
    matched,
    notOnOrder,
    notInvoiced: orderLines.filter((o) => !used.has(o)),
    flags,
    tolerance: formatDecimal(tolerance),
  };
}
