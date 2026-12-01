// Closing an invoice check: approval once every difference has a decision, the dispute text
// for the supplier, and the unit costs the accepted price changes imply. Plain functions; the
// review page calls them with the data layer and the Shopify reads.

import { compare, parseDecimal, ZERO } from "./decimal.ts";
import { reviewInvoice, storedValues } from "./invoice-review.ts";
import type {
  Review,
  ReviewFlag,
  ReviewInvoice,
  ReviewSources,
} from "./invoice-review.ts";
import { formatMoney } from "./money.ts";
import { matchKey } from "./supplier-names.ts";

/** Above this length a mailto link may be cut off by the browser or mail app. */
export const MAILTO_MAX = 1800;

/** What the approval records in the audit log next to who approved and when. */
// Type aliases rather than interfaces, so the summary can be stored as JSON in the audit log.
export type ApprovalSummary = {
  accepted: number;
  disputed: number;
  amountInDispute: string;
  currency: string;
  costChanges: CostChange[];
};

export interface ApproveStore {
  get(id: string): Promise<ReviewInvoice | null>;
  /** Marks the invoice approved with an audit entry; refuses one that is approved already. */
  approve(id: string, summary: ApprovalSummary): Promise<unknown>;
}

export type ApproveResult =
  | { ok: true; summary: ApprovalSummary }
  | { ok: false; error: string };

/**
 * Approves an invoice when the match, run again now, finds no difference without a decision.
 * The check uses a fresh match rather than the stored status, so a change in Shopify since the
 * page was opened (a new shipment, an edited cost) is decided on before approval.
 */
export async function approveInvoice(
  store: ApproveStore,
  id: string,
  sources: ReviewSources,
): Promise<ApproveResult> {
  const invoice = await store.get(id);
  if (!invoice) return { ok: false, error: "The invoice was not found" };
  if (invoice.status === "approved") {
    return { ok: false, error: "This invoice is already approved" };
  }
  if (invoice.status === "uploaded") {
    return { ok: false, error: "Read the invoice first" };
  }
  const outcome = await reviewInvoice(
    invoice.purchaseOrderId,
    storedValues(invoice),
    invoice.decisions,
    sources,
  );
  if (!outcome.ok) {
    return { ok: false, error: "The purchase order no longer exists in Shopify" };
  }
  const { review } = outcome;
  if (review.openFlags > 0) {
    return {
      ok: false,
      error:
        review.openFlags === 1
          ? "Decide on the last difference before approving"
          : `Decide on every difference before approving: ${review.openFlags} are still open`,
    };
  }
  const flags = [...review.rows.flatMap((r) => r.flags), ...review.invoiceFlags];
  const summary: ApprovalSummary = {
    accepted: flags.filter((f) => f.decision?.decision === "accept").length,
    disputed: review.disputedFlags,
    amountInDispute: review.amountInDispute,
    currency: review.currency,
    costChanges: acceptedCostChanges(review),
  };
  await store.approve(id, summary);
  return { ok: true, summary };
}

export type CostChange = {
  item: string;
  sku: string | null;
  /** Where Shopify keeps the item's unit cost; null for an order line without one. */
  inventoryItemId: string | null;
  /** The unit cost on the purchase order. */
  from: string;
  /** The unit price the invoice bills, which the merchant accepted. */
  to: string;
};

function priceValues(flag: ReviewFlag): { invoiced: string; ordered: string } | null {
  try {
    const parsed: unknown = JSON.parse(flag.values);
    if (typeof parsed !== "object" || parsed === null) return null;
    const { invoiced, ordered } = parsed as Record<string, unknown>;
    if (typeof invoiced !== "string" || typeof ordered !== "string") return null;
    if (parseDecimal(invoiced) === null || parseDecimal(ordered) === null) return null;
    return { invoiced, ordered };
  } catch {
    return null;
  }
}

/** The unit costs to update: each accepted "billed at a different price" on an order line. */
export function acceptedCostChanges(review: Review): CostChange[] {
  const changes: CostChange[] = [];
  for (const row of review.rows) {
    if (!row.order) continue;
    for (const flag of row.flags) {
      if (flag.kind !== "price_differs" || flag.decision?.decision !== "accept") continue;
      const prices = priceValues(flag);
      if (!prices) continue;
      changes.push({
        item: row.order.title,
        sku: row.order.sku,
        inventoryItemId: row.order.inventoryItemId,
        from: prices.ordered,
        to: prices.invoiced,
      });
    }
  }
  return changes;
}

export interface DisputeInput {
  invoiceNo: string | null;
  invoiceDate: string | null;
  purchaseOrderName: string;
  /** The invoice lines as read, to name a line that is not on the order. */
  lines: readonly { id: string; description: string | null; supplierSku: string | null }[];
  review: Review;
}

export interface DisputedItem {
  /** The item, or "The whole invoice". */
  about: string;
  text: string;
  note: string | null;
  /** Overbilled amount, when the difference has one. */
  amount: string | null;
}

function lineLabel(
  lineId: string,
  review: Review,
  lines: DisputeInput["lines"],
): string {
  const row = review.rows.find((r) => r.lineId === lineId);
  if (row?.order) {
    return row.order.sku ? `${row.order.title} (SKU ${row.order.sku})` : row.order.title;
  }
  const line = lines.find((l) => l.id === lineId);
  const name = line?.description?.trim() || "Invoice line";
  return line?.supplierSku ? `${name} (your SKU ${line.supplierSku})` : name;
}

/** Every disputed difference in invoice order, the invoice-wide ones last. */
export function disputedItems(input: DisputeInput): DisputedItem[] {
  const items: DisputedItem[] = [];
  const add = (flag: ReviewFlag, about: string) => {
    if (flag.decision?.decision !== "dispute") return;
    const amount = parseDecimal(flag.amount);
    items.push({
      about,
      text: flag.text,
      note: flag.decision.note,
      amount: amount !== null && compare(amount, ZERO) > 0 ? flag.amount : null,
    });
  };
  for (const row of input.review.rows) {
    for (const flag of row.flags) add(flag, lineLabel(row.lineId, input.review, input.lines));
  }
  for (const flag of input.review.invoiceFlags) add(flag, "The whole invoice");
  return items;
}

function invoiceName(input: DisputeInput): string {
  const number = input.invoiceNo?.trim() ? `invoice ${input.invoiceNo.trim()}` : "your invoice";
  return input.invoiceDate ? `${number} dated ${input.invoiceDate}` : number;
}

export interface DisputeMessage {
  subject: string;
  body: string;
}

/**
 * A ready-to-send message listing each disputed difference with its numbers and the
 * merchant's note. Null when nothing was disputed.
 */
export function disputeMessage(input: DisputeInput): DisputeMessage | null {
  const items = disputedItems(input);
  if (items.length === 0) return null;
  const currency = input.review.currency;
  const money = (amount: string) => formatMoney({ amount, currencyCode: currency });
  const lines = [
    "Hello,",
    "",
    `We checked ${invoiceName(input)} against our purchase order ${input.purchaseOrderName} and found the following:`,
    "",
  ];
  items.forEach((item, i) => {
    const amount = item.amount ? ` Overbilled: ${money(item.amount)}.` : "";
    lines.push(`${i + 1}. ${item.about}: ${item.text}.${amount}`);
    if (item.note) lines.push(`   ${item.note}`);
  });
  const total = parseDecimal(input.review.amountInDispute);
  if (total !== null && compare(total, ZERO) > 0) {
    lines.push("", `Amount in dispute: ${money(input.review.amountInDispute)}`);
  }
  lines.push("", "Please send a corrected invoice or a credit note.", "", "Thank you");
  const number = input.invoiceNo?.trim();
  return {
    subject: `${number ? `Invoice ${number}` : "Invoice"} for purchase order ${input.purchaseOrderName}: disputed lines`,
    body: lines.join("\n"),
  };
}

const SIMPLE_EMAIL = /^[^\s?&#<>"%,;]+@[^\s?&#<>"%,;]+$/;

/**
 * A "Send from your email" link. The body is left out when the link would be too long for
 * mail apps; the page then asks the merchant to paste the copied text.
 */
export function disputeMailto(
  email: string | null,
  message: DisputeMessage,
): { href: string; bodyIncluded: boolean } {
  const to = email && SIMPLE_EMAIL.test(email) ? email : "";
  const base = `mailto:${to}?subject=${encodeURIComponent(message.subject)}`;
  const full = `${base}&body=${encodeURIComponent(message.body)}`;
  return full.length <= MAILTO_MAX
    ? { href: full, bodyIncluded: true }
    : { href: base, bodyIncluded: false };
}

/** The saved supplier's email for the order's supplier name, matched on name or other spelling. */
export function supplierEmailFor(
  supplierName: string | null,
  suppliers: readonly { name: string; email: string | null; aliases: readonly { name: string }[] }[],
): string | null {
  if (!supplierName) return null;
  const key = matchKey(supplierName);
  if (key === "") return null;
  const found = suppliers.find(
    (s) => matchKey(s.name) === key || s.aliases.some((a) => matchKey(a.name) === key),
  );
  return found?.email ?? null;
}

export interface ClosingView {
  /** Differences still without a decision; approval waits for zero. */
  openFlags: number;
  costChanges: CostChange[];
  /** The message for the supplier, when something was disputed. */
  dispute:
    | (DisputeMessage & { mailto: string; bodyIncluded: boolean; emailKnown: boolean })
    | null;
}

/** The closing part of the review page: approval state, costs to update and the dispute text. */
export function closingView(input: DisputeInput, supplierEmail: string | null): ClosingView {
  const message = disputeMessage(input);
  let dispute: ClosingView["dispute"] = null;
  if (message) {
    const link = disputeMailto(supplierEmail, message);
    dispute = {
      ...message,
      mailto: link.href,
      bodyIncluded: link.bodyIncluded,
      emailKnown: link.href.startsWith("mailto:?") === false,
    };
  }
  return {
    openFlags: input.review.openFlags,
    costChanges: acceptedCostChanges(input.review),
    dispute,
  };
}
