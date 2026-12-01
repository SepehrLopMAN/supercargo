// The invoice review: what the reader read (as corrected by the merchant), what the match found
// against the purchase order, and the merchant's decision on each difference. Plain functions;
// the page loads its sources through `loadInvoiceReview`.

import {
  add,
  compare,
  div,
  formatDecimal,
  fromInteger,
  mul,
  parseDecimal,
  sub,
  ZERO,
} from "./decimal.ts";
import type { Decimal } from "./decimal.ts";
import { matchInvoice } from "./invoice-match.ts";
import type {
  InvoiceFlag,
  InvoiceInput,
  LineFlag,
  MatchResult,
} from "./invoice-match.ts";
import { LINE_FIELDS } from "./invoice-reader/types.ts";
import type { LineField, ReadResult } from "./invoice-reader/types.ts";
import { itemTitle } from "./item-title.ts";
import { problemOf } from "./load-problem.ts";
import type { LoadProblem, ReportLoadFailure } from "./load-problem.ts";
import { ShopifyApiError } from "./shopify/client.ts";
import { deriveReceiving } from "./receiving.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

/** Lines read below this confidence (0 to 1) are marked for the merchant to check. */
export const UNSURE_BELOW = "0.8";
export const MAX_REVIEW_LINES = 300;
const MAX_TEXT = 500;
export const MAX_NOTE = 1000;

export const VALUE_HEADER_FIELDS = [
  "invoiceNo",
  "invoiceDate",
  "currency",
  "subtotal",
  "tax",
  "shipping",
  "total",
] as const;
export type ValueHeaderField = (typeof VALUE_HEADER_FIELDS)[number];
const HEADER_AMOUNTS = new Set<string>(["subtotal", "tax", "shipping", "total"]);
const LINE_AMOUNTS = new Set<string>(["quantity", "unitPrice", "lineTotal"]);

export type ValueHeader = Record<ValueHeaderField, string | null>;

export interface ValueLine extends Record<LineField, string | null> {
  /** The stored line's ID; null for a line the merchant added. */
  id: string | null;
  /** Lowest confidence of the line's values, 0 to 1; null once the merchant entered or changed it. */
  confidence: string | null;
}

export interface InvoiceValues {
  header: ValueHeader;
  lines: ValueLine[];
}

/** A line as stored: it has its ID. */
export type StoredLine = Omit<ValueLine, "id"> & { id: string };

/** An invoice's values as stored. */
export interface StoredValues {
  header: ValueHeader;
  lines: StoredLine[];
}

/** Confidence 0–100 from the reader as a decimal string from 0 to 1. */
function confidenceText(confidence: number): string {
  const clamped = Math.min(100, Math.max(0, Math.round(confidence)));
  return formatDecimal(div(fromInteger(clamped), fromInteger(100)));
}

/** What the reader read, in the shape the invoice keeps. A line's confidence is its weakest read value. */
export function valuesFromReading(result: ReadResult): InvoiceValues {
  const h = result.header.values;
  return {
    header: {
      invoiceNo: h.invoiceNumber,
      invoiceDate: h.invoiceDate,
      currency: h.currency,
      subtotal: h.subtotal,
      tax: h.tax,
      shipping: h.shipping,
      total: h.total,
    },
    lines: result.lines.slice(0, MAX_REVIEW_LINES).map((line) => {
      const read = LINE_FIELDS.filter((f) => line.values[f] !== null).map(
        (f) => line.confidence[f],
      );
      return {
        id: null,
        ...line.values,
        confidence: confidenceText(read.length === 0 ? 0 : Math.min(...read)),
      };
    }),
  };
}

export function isUnsure(line: { confidence: string | null }): boolean {
  const c = parseDecimal(line.confidence);
  const limit = parseDecimal(UNSURE_BELOW);
  return c !== null && limit !== null && compare(c, limit) < 0;
}

export type FormErrors = Record<string, string>;
export type ParseResult =
  | { ok: true; values: InvoiceValues }
  | { ok: false; errors: FormErrors };

const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

function validDay(text: string): boolean {
  const m = ISO_DAY.exec(text);
  if (!m) return false;
  const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return (
    date.getUTCFullYear() === +m[1] &&
    date.getUTCMonth() === +m[2] - 1 &&
    date.getUTCDate() === +m[3]
  );
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** An amount as typed: null when empty, the normalised decimal, or an error. */
function amount(
  raw: string,
  allowNegative: boolean,
): { value: string | null } | { error: string } {
  if (raw === "") return { value: null };
  const parsed = parseDecimal(raw);
  if (parsed === null) return { error: "Enter a number, like 12.50" };
  if (!allowNegative && compare(parsed, ZERO) < 0) {
    return { error: "Can't be negative" };
  }
  return { value: formatDecimal(parsed) };
}

/**
 * Reads the correction form: header fields `header.<field>`, lines `line.<i>.<field>` with
 * `line.<i>.id` (empty for the blank row that adds a line) and `line.<i>.remove`. A line keeps
 * its reader confidence only while none of its values changed. `stored` are the invoice's lines
 * now; a line ID that isn't one of them is rejected.
 */
export function parseValuesForm(
  form: FormData,
  stored: StoredLine[],
): ParseResult {
  const errors: FormErrors = {};
  const header = {} as ValueHeader;
  for (const field of VALUE_HEADER_FIELDS) {
    const raw = text(form, `header.${field}`);
    const name = `header.${field}`;
    if (HEADER_AMOUNTS.has(field)) {
      // Discounts are negative lines; the invoice's own amounts are not negative.
      const result = amount(raw, false);
      if ("error" in result) errors[name] = result.error;
      else header[field] = result.value;
      continue;
    }
    if (raw.length > MAX_TEXT) errors[name] = "Too long";
    else if (field === "invoiceDate" && raw !== "" && !validDay(raw)) {
      errors[name] = "Enter the date as YYYY-MM-DD";
    } else if (field === "currency" && raw !== "" && !/^[A-Za-z]{3}$/.test(raw)) {
      errors[name] = "Enter a three-letter currency code, like EUR";
    }
    header[field] =
      raw === "" ? null : field === "currency" ? raw.toUpperCase() : raw;
  }

  const byId = new Map(stored.map((l) => [l.id, l]));
  const seen = new Set<string>();
  const lines: ValueLine[] = [];
  for (let i = 0; i <= MAX_REVIEW_LINES; i++) {
    const prefix = `line.${i}`;
    if (!form.has(`${prefix}.id`)) break;
    const id = text(form, `${prefix}.id`) || null;
    if (id !== null && (!byId.has(id) || seen.has(id))) {
      errors.form = "The invoice changed since the page was opened. Reload it.";
      continue;
    }
    if (id !== null) seen.add(id);
    if (form.get(`${prefix}.remove`) === "on") continue;
    const line = { id, confidence: null } as ValueLine;
    for (const field of LINE_FIELDS) {
      const raw = text(form, `${prefix}.${field}`);
      const name = `${prefix}.${field}`;
      if (LINE_AMOUNTS.has(field)) {
        const result = amount(raw, field !== "quantity");
        if ("error" in result) errors[name] = result.error;
        else line[field] = result.value;
      } else if (raw.length > MAX_TEXT) {
        errors[name] = "Too long";
      } else {
        line[field] = raw === "" ? null : raw;
      }
    }
    // The blank row adds a line only when something was typed in it.
    if (id === null && LINE_FIELDS.every((f) => !line[f])) continue;
    const before = id === null ? undefined : byId.get(id);
    if (before && LINE_FIELDS.every((f) => (before[f] ?? null) === (line[f] ?? null))) {
      line.confidence = before.confidence;
    }
    lines.push(line);
  }
  if (lines.length > MAX_REVIEW_LINES) {
    errors.form = `An invoice can have at most ${MAX_REVIEW_LINES} lines`;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, values: { header, lines } };
}

/** The invoice as `matchInvoice` compares it. Lines are identified by their stored IDs. */
export function toMatchInput(
  values: StoredValues,
): InvoiceInput {
  const h = values.header;
  return {
    currency: h.currency,
    subtotal: h.subtotal,
    tax: h.tax,
    shipping: h.shipping,
    total: h.total,
    lines: values.lines.map((l) => ({
      id: l.id,
      description: l.description,
      supplierSku: l.supplierSku,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
    })),
  };
}

export type Decision = "accept" | "dispute";

export interface StoredDecision {
  flagKey: string;
  flagValues: string;
  decision: string;
  note: string | null;
}

export interface ReviewFlag {
  /** "<invoice line id>:<kind>" or "invoice:<kind>". */
  key: string;
  /** The kind of difference, e.g. "price_differs" or "not_on_order". */
  kind: string;
  /** The numbers the flag stands for; a decision applies only while they are the same. */
  values: string;
  /** The invoice line it is about; null for the invoice as a whole. */
  lineId: string | null;
  /** The difference in words, with its numbers. */
  text: string;
  /** Overbilled amount (negative: underbilled); null when the flag has no amount. */
  amount: string | null;
  decision: { decision: Decision; note: string | null } | null;
}

export interface ReviewRow {
  lineId: string;
  /** The order line it was paired with; null when it is not on the order. */
  order: {
    title: string;
    sku: string | null;
    /** The Shopify inventory item, where the unit cost is kept. */
    inventoryItemId: string | null;
    ordered: number;
    accepted: number;
    unitCost: string | null;
  } | null;
  pairedBy: "supplier_sku" | "sku" | "description" | null;
  invoicedAmount: string | null;
  expectedAmount: string | null;
  flags: ReviewFlag[];
}

export interface Review {
  currency: string;
  rows: ReviewRow[];
  /** Flags about the invoice as a whole. */
  invoiceFlags: ReviewFlag[];
  /** Order lines no invoice line bills (normal for a partial invoice). */
  notInvoiced: { title: string; ordered: number; accepted: number }[];
  /** Ordered quantity × unit cost, when every line has a cost. */
  orderTotal: string | null;
  /** Accepted quantity × unit cost, when every paired line has a cost. */
  acceptedTotal: string | null;
  openFlags: number;
  disputedFlags: number;
  /** Sum of the disputed overbilled amounts (per line the largest, since a line's differences overlap). */
  amountInDispute: string;
}

function lineFlagText(flag: LineFlag): string {
  switch (flag.kind) {
    case "price_differs":
      return `Billed at ${flag.invoiced} each, ordered at ${flag.ordered} (difference ${flag.difference})`;
    case "more_than_accepted":
      return `Billed for ${flag.invoiced}, ${flag.accepted} accepted`;
    case "more_than_ordered":
      return `Billed for ${flag.invoiced}, ${flag.ordered} ordered`;
    case "less_than_accepted":
      return `Billed for ${flag.invoiced}, ${flag.accepted} accepted: the rest may be billed later`;
    case "line_total_wrong":
      return `Line total ${flag.stated}, but quantity × price is ${flag.calculated}`;
    case "missing_value":
      return flag.field === "quantity"
        ? "The quantity could not be read: fill it in"
        : "The price could not be read: fill it in";
    case "no_order_cost":
      return "The order line has no cost, so the price can't be checked";
  }
}

function invoiceFlagText(flag: InvoiceFlag): string {
  switch (flag.kind) {
    case "currency_differs":
      return `The invoice is in ${flag.invoice}, the order in ${flag.order}`;
    case "order_is_draft":
      return "The order is still a draft in Shopify: nothing was ordered yet";
    case "lines_do_not_add_up":
      return `The lines add up to ${flag.calculated}, the subtotal says ${flag.stated}`;
    case "total_does_not_add_up":
      return `Subtotal, tax and shipping add up to ${flag.calculated}, the total says ${flag.stated}`;
  }
}

/** The price per unit the line bills: stated, or the total over the quantity. */
function linePrice(line: InvoiceInput["lines"][number]): Decimal | null {
  const price = parseDecimal(line.unitPrice);
  if (price !== null) return price;
  const total = parseDecimal(line.lineTotal);
  const quantity = parseDecimal(line.quantity);
  if (total === null || quantity === null || quantity === ZERO) return null;
  return div(total, quantity);
}

function lineFlagAmount(
  flag: LineFlag,
  line: InvoiceInput["lines"][number],
): Decimal | null {
  const price = linePrice(line);
  const quantity = parseDecimal(line.quantity);
  switch (flag.kind) {
    case "price_differs": {
      const diff = parseDecimal(flag.difference);
      return diff === null || quantity === null ? null : mul(diff, quantity);
    }
    case "more_than_accepted":
    case "more_than_ordered": {
      const billed = parseDecimal(flag.invoiced);
      const limit = fromInteger(
        flag.kind === "more_than_accepted" ? flag.accepted : flag.ordered,
      );
      return billed === null || price === null ? null : mul(sub(billed, limit), price);
    }
    case "line_total_wrong": {
      const stated = parseDecimal(flag.stated);
      const calculated = parseDecimal(flag.calculated);
      return stated === null || calculated === null ? null : sub(stated, calculated);
    }
    default:
      return null;
  }
}

function invoiceFlagAmount(flag: InvoiceFlag): Decimal | null {
  if (flag.kind !== "lines_do_not_add_up" && flag.kind !== "total_does_not_add_up") {
    return null;
  }
  const stated = parseDecimal(flag.stated);
  const calculated = parseDecimal(flag.calculated);
  return stated === null || calculated === null ? null : sub(stated, calculated);
}

function decisionFor(
  key: string,
  values: string,
  decisions: ReadonlyMap<string, StoredDecision>,
): ReviewFlag["decision"] {
  const d = decisions.get(key);
  if (!d || d.flagValues !== values) return null;
  if (d.decision !== "accept" && d.decision !== "dispute") return null;
  return { decision: d.decision, note: d.note };
}

function makeFlag(
  key: string,
  valuesObject: unknown,
  lineId: string | null,
  flagText: string,
  amountValue: Decimal | null,
  decisions: ReadonlyMap<string, StoredDecision>,
): ReviewFlag {
  const values = JSON.stringify(valuesObject);
  return {
    key,
    kind: key.slice(key.lastIndexOf(":") + 1),
    values,
    lineId,
    text: flagText,
    amount: amountValue === null ? null : formatDecimal(amountValue),
    decision: decisionFor(key, values, decisions),
  };
}

function positive(value: string | null): Decimal {
  const d = parseDecimal(value);
  return d !== null && compare(d, ZERO) > 0 ? d : ZERO;
}

/**
 * Turns a match result into the rows and flags the review screen shows, with each flag's
 * current decision. A decision taken on other numbers (the merchant corrected a value since)
 * no longer counts, so the flag shows as open again.
 */
export function buildReview(
  input: InvoiceInput,
  match: MatchResult,
  order: PurchaseOrder,
  decisions: readonly StoredDecision[],
): Review {
  const byKey = new Map(decisions.map((d) => [d.flagKey, d]));
  const rows: ReviewRow[] = [];
  const matchedById = new Map(match.matched.map((m) => [m.invoiceLine.id, m]));
  const notOnOrder = new Map(match.notOnOrder.map((n) => [n.invoiceLine.id, n]));

  for (const line of input.lines) {
    const m = matchedById.get(line.id);
    if (m) {
      rows.push({
        lineId: line.id,
        order: {
          title: itemTitle(m.orderLine.line.title, m.orderLine.line.variantTitle),
          sku: m.orderLine.line.sku,
          inventoryItemId: m.orderLine.line.inventoryItemId,
          ordered: m.orderLine.ordered,
          accepted: m.orderLine.accepted,
          unitCost: m.orderLine.line.unitCost?.amount ?? null,
        },
        pairedBy: m.pairedBy,
        invoicedAmount: m.invoicedAmount,
        expectedAmount: m.expectedAmount,
        flags: m.flags.map((flag) =>
          makeFlag(
            `${line.id}:${flag.kind}`,
            flag,
            line.id,
            lineFlagText(flag),
            lineFlagAmount(flag, line),
            byKey,
          ),
        ),
      });
      continue;
    }
    const n = notOnOrder.get(line.id);
    const billed = n?.invoicedAmount ?? null;
    rows.push({
      lineId: line.id,
      order: null,
      pairedBy: null,
      invoicedAmount: billed,
      expectedAmount: null,
      flags: [
        makeFlag(
          `${line.id}:not_on_order`,
          {
            kind: "not_on_order",
            description: line.description,
            supplierSku: line.supplierSku,
            quantity: line.quantity,
            amount: billed,
          },
          line.id,
          billed === null
            ? "Not on the order, or not recognised"
            : `Billed ${billed}, but not on the order (or not recognised)`,
          parseDecimal(billed),
          byKey,
        ),
      ],
    });
  }

  const invoiceFlags = match.flags.map((flag) =>
    makeFlag(
      `invoice:${flag.kind}`,
      flag,
      null,
      invoiceFlagText(flag),
      invoiceFlagAmount(flag),
      byKey,
    ),
  );

  let open = 0;
  let disputed = 0;
  let inDispute = ZERO;
  for (const row of rows) {
    let largest = ZERO;
    for (const flag of row.flags) {
      if (flag.decision === null) open++;
      else if (flag.decision.decision === "dispute") {
        disputed++;
        const a = positive(flag.amount);
        if (compare(a, largest) > 0) largest = a;
      }
    }
    inDispute = add(inDispute, largest);
  }
  for (const flag of invoiceFlags) {
    if (flag.decision === null) open++;
    else if (flag.decision.decision === "dispute") {
      disputed++;
      inDispute = add(inDispute, positive(flag.amount));
    }
  }

  const costs = order.lines.map((l) => parseDecimal(l.unitCost?.amount));
  const orderTotal = costs.every((c) => c !== null)
    ? formatDecimal(
        add(ZERO, ...order.lines.map((l, i) => mul(fromInteger(l.quantity), costs[i] as Decimal))),
      )
    : null;
  const expected = match.matched.map((m) => parseDecimal(m.expectedAmount));
  const acceptedTotal = expected.every((e) => e !== null)
    ? formatDecimal(add(ZERO, ...(expected as Decimal[])))
    : null;

  return {
    currency: (input.currency?.trim().toUpperCase() || order.currency).toUpperCase(),
    rows,
    invoiceFlags,
    notInvoiced: match.notInvoiced.map((o) => ({
      title: itemTitle(o.line.title, o.line.variantTitle),
      ordered: o.ordered,
      accepted: o.accepted,
    })),
    orderTotal,
    acceptedTotal,
    openFlags: open,
    disputedFlags: disputed,
    amountInDispute: formatDecimal(inDispute),
  };
}

export function allFlags(review: Review): ReviewFlag[] {
  return [...review.rows.flatMap((r) => r.flags), ...review.invoiceFlags];
}

export type DecisionForm =
  | { ok: true; flagKey: string; decision: Decision; note: string | null }
  | { ok: false; error: string };

/** The decision form: `flagKey`, `decision` (accept or dispute) and `note`, required to dispute. */
export function parseDecisionForm(form: FormData): DecisionForm {
  const flagKey = text(form, "flagKey");
  const decision = text(form, "decision");
  const note = text(form, "note");
  if (flagKey === "" || flagKey.length > 200) {
    return { ok: false, error: "Choose a difference to decide on" };
  }
  if (decision !== "accept" && decision !== "dispute") {
    return { ok: false, error: "Choose accept or dispute" };
  }
  if (note.length > MAX_NOTE) {
    return { ok: false, error: `Keep the note under ${MAX_NOTE} characters` };
  }
  if (decision === "dispute" && note === "") {
    return { ok: false, error: "Add a note saying what you dispute" };
  }
  return { ok: true, flagKey, decision, note: note === "" ? null : note };
}

/** "read" until every difference has a decision, then "reviewed". Other statuses stay. */
export function statusAfterReview(status: string, openFlags: number): string {
  if (status !== "read" && status !== "reviewed") return status;
  return openFlags === 0 ? "reviewed" : "read";
}

export interface ReviewSources {
  /** The purchase order with its lines; null when it no longer exists in Shopify. */
  getOrder: (id: string) => Promise<PurchaseOrder | null>;
  listShipments: (purchaseOrderId: string) => Promise<Shipment[]>;
  /** Supplier SKUs the merchant saved, by inventory item ID. */
  savedSupplierSkus: (inventoryItemIds: string[]) => Promise<Map<string, string>>;
}

export type ReviewOutcome =
  | { ok: true; order: PurchaseOrder; review: Review }
  | { ok: false; reason: "order_missing" };

/** Loads the order and its receiving and runs the match on the invoice's current values. */
export async function reviewInvoice(
  purchaseOrderId: string,
  values: StoredValues,
  decisions: readonly StoredDecision[],
  sources: ReviewSources,
): Promise<ReviewOutcome> {
  const order = await sources.getOrder(purchaseOrderId);
  if (!order) return { ok: false, reason: "order_missing" };
  const shipments =
    order.status === "DRAFT" ? [] : await sources.listShipments(order.id);
  const receiving = deriveReceiving(order, shipments);
  const itemIds = order.lines
    .map((l) => l.inventoryItemId)
    .filter((id): id is string => id !== null);
  const saved = itemIds.length === 0 ? new Map<string, string>() : await sources.savedSupplierSkus(itemIds);
  const input = toMatchInput(values);
  const match = matchInvoice(input, order, receiving, { savedSupplierSkus: saved });
  return { ok: true, order, review: buildReview(input, match, order, decisions) };
}

/** The stored invoice row and lines as review values. */
export function storedValues(
  invoice: ValueHeader & {
    lines: (Record<LineField, string | null> & {
      id: string;
      confidence: string | null;
    })[];
  },
): StoredValues {
  const header = {} as ValueHeader;
  for (const field of VALUE_HEADER_FIELDS) header[field] = invoice[field];
  return {
    header,
    lines: invoice.lines.map((l) => ({
      id: l.id,
      description: l.description,
      supplierSku: l.supplierSku,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
      confidence: l.confidence,
    })),
  };
}

/** What the review page needs from the data layer. */
export interface ReviewInvoice extends ValueHeader {
  id: string;
  status: string;
  purchaseOrderId: string;
  purchaseOrderName: string;
  fileName: string;
  storageKey: string | null;
  lines: (Record<LineField, string | null> & {
    id: string;
    confidence: string | null;
  })[];
  decisions: StoredDecision[];
}

export type ReviewPage =
  | { state: "unread"; values: StoredValues }
  | { state: "order_missing"; values: StoredValues }
  | { state: "problem"; values: StoredValues; problem: LoadProblem }
  | {
      state: "ready";
      values: StoredValues;
      review: Review;
      supplierName: string | null;
      orderStatus: string;
    };

/**
 * The review of a stored invoice: nothing to compare until it was read (or entered by hand),
 * otherwise the match against its order as Shopify has it now.
 */
export async function loadReviewPage(
  invoice: ReviewInvoice,
  sources: ReviewSources & { reportFailure?: ReportLoadFailure },
): Promise<ReviewPage> {
  const values = storedValues(invoice);
  if (invoice.status === "uploaded") return { state: "unread", values };
  try {
    const outcome = await reviewInvoice(
      invoice.purchaseOrderId,
      values,
      invoice.decisions,
      sources,
    );
    if (!outcome.ok) return { state: "order_missing", values };
    return {
      state: "ready",
      values,
      review: outcome.review,
      supplierName: outcome.order.supplierName,
      orderStatus: outcome.order.status,
    };
  } catch (error) {
    if (error instanceof ShopifyApiError) {
      sources.reportFailure?.(
        `purchase order ${invoice.purchaseOrderName} for an invoice review`,
        error,
      );
      return { state: "problem", values, problem: problemOf(error) };
    }
    throw error;
  }
}

export interface ReviewStore {
  get(id: string): Promise<ReviewInvoice | null>;
  setStatus(id: string, status: string): Promise<unknown>;
  decide(
    id: string,
    input: { flagKey: string; flagValues: string; decision: Decision; note: string | null },
  ): Promise<void>;
}

export type DecideResult = { ok: true } | { ok: false; error: string };

/**
 * Records a decision on a difference as the match finds it now. The flag's numbers come from a
 * fresh match, not from the form, so a decision is always on what the merchant can see.
 */
export async function decideOnFlag(
  store: ReviewStore,
  id: string,
  form: FormData,
  sources: ReviewSources,
): Promise<DecideResult> {
  const parsed = parseDecisionForm(form);
  if (!parsed.ok) return parsed;
  const invoice = await store.get(id);
  if (!invoice) return { ok: false, error: "The invoice was not found" };
  if (invoice.status === "approved") {
    return { ok: false, error: "An approved invoice can't be changed" };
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
  const flag = allFlags(outcome.review).find((f) => f.key === parsed.flagKey);
  if (!flag) {
    return {
      ok: false,
      error: "This difference changed since the page was opened. Check it again.",
    };
  }
  await store.decide(id, {
    flagKey: flag.key,
    flagValues: flag.values,
    decision: parsed.decision,
    note: parsed.note,
  });
  await refreshStatus(store, id, sources);
  return { ok: true };
}

/**
 * Moves the invoice between "read" and "reviewed" as its open differences change. When Shopify
 * can't be read the status stays as it is.
 */
export async function refreshStatus(
  store: ReviewStore,
  id: string,
  sources: ReviewSources,
): Promise<void> {
  const invoice = await store.get(id);
  if (!invoice || (invoice.status !== "read" && invoice.status !== "reviewed")) {
    return;
  }
  let outcome: ReviewOutcome;
  try {
    outcome = await reviewInvoice(
      invoice.purchaseOrderId,
      storedValues(invoice),
      invoice.decisions,
      sources,
    );
  } catch (error) {
    // The values are saved; the status follows on the next save or decision.
    if (error instanceof ShopifyApiError) return;
    throw error;
  }
  if (!outcome.ok) return;
  const next = statusAfterReview(invoice.status, outcome.review.openFlags);
  if (next !== invoice.status) await store.setStatus(id, next);
}
