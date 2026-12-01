// Writing accepted invoice prices to Shopify as unit costs: the last step of an invoice check.
// It runs only after the invoice is approved, on a separate confirmation that lists every change,
// and each change is checked against Shopify's current cost first. Plain functions; the review
// page passes in the Shopify reads and the write.

import { compare, parseDecimal } from "./decimal.ts";
import { acceptedCostChanges } from "./invoice-approve.ts";
import type { CostChange } from "./invoice-approve.ts";
import { reviewInvoice, storedValues } from "./invoice-review.ts";
import type { ReviewInvoice, ReviewSources } from "./invoice-review.ts";
import type { Money } from "./shopify/client.ts";

/**
 * What happens to one accepted price:
 * - `update`: Shopify's cost differs and will be set to the accepted price;
 * - `same`: Shopify already has that cost;
 * - `no_item`: the order line has no item in Shopify any more (deleted product);
 * - `currency`: the invoice is in another currency than the store, so the price can't be used
 *   as a cost without a conversion the app does not guess;
 * - `conflict`: two lines accepted different prices for the same item, so the merchant sets it.
 */
export type CostUpdateState = "update" | "same" | "no_item" | "currency" | "conflict";

export interface CostUpdateRow {
  item: string;
  sku: string | null;
  inventoryItemId: string | null;
  /** Shopify's cost now; null when the item has none or could not be found. */
  current: string | null;
  to: string;
  state: CostUpdateState;
}

export interface CostUpdatePlan {
  rows: CostUpdateRow[];
  /** The rows that will be written. */
  toWrite: number;
  shopCurrency: string;
}

const NOTES: Record<Exclude<CostUpdateState, "update">, string> = {
  same: "Shopify already has this cost",
  no_item: "The item no longer exists in Shopify",
  currency: "The invoice is in another currency than your store; update this cost by hand",
  conflict: "Two lines accepted different prices for this item; update this cost by hand",
};

export function stateNote(state: CostUpdateState): string | null {
  return state === "update" ? null : NOTES[state];
}

/**
 * Decides, per accepted price, whether it is written. `current` holds Shopify's unit cost per
 * inventory item (an item missing from the map no longer exists).
 */
export function planCostUpdates(
  changes: readonly CostChange[],
  current: ReadonlyMap<string, Money | null>,
  invoiceCurrency: string,
  shopCurrency: string,
): CostUpdatePlan {
  const targets = new Map<string, Set<string>>();
  for (const change of changes) {
    if (!change.inventoryItemId) continue;
    const price = parseDecimal(change.to);
    const set = targets.get(change.inventoryItemId) ?? new Set<string>();
    set.add(price === null ? change.to : price.toString());
    targets.set(change.inventoryItemId, set);
  }

  const seen = new Set<string>();
  const rows: CostUpdateRow[] = [];
  for (const change of changes) {
    const id = change.inventoryItemId;
    const base = { item: change.item, sku: change.sku, inventoryItemId: id, to: change.to };
    if (id !== null && seen.has(id)) continue; // one row per item
    if (id !== null) seen.add(id);
    if (!id || !current.has(id)) {
      rows.push({ ...base, current: null, state: "no_item" });
      continue;
    }
    const cost = current.get(id) ?? null;
    const row = { ...base, current: cost?.amount ?? null };
    if (invoiceCurrency !== shopCurrency || (cost && cost.currencyCode !== shopCurrency)) {
      rows.push({ ...row, state: "currency" });
    } else if ((targets.get(id)?.size ?? 0) > 1) {
      rows.push({ ...row, state: "conflict" });
    } else {
      const now = cost ? parseDecimal(cost.amount) : null;
      const to = parseDecimal(change.to);
      const same = now !== null && to !== null && compare(now, to) === 0;
      rows.push({ ...row, state: same ? "same" : "update" });
    }
  }
  return { rows, toWrite: rows.filter((r) => r.state === "update").length, shopCurrency };
}

export interface CostReads {
  /** Shopify's unit cost per inventory item; deleted items are left out. */
  unitCosts(ids: string[]): Promise<Map<string, Money | null>>;
  shopCurrency(): Promise<string>;
}

/** The plan for an approved invoice, from a fresh review and Shopify's current costs. */
export async function costUpdatePlan(
  invoice: ReviewInvoice,
  sources: ReviewSources,
  reads: CostReads,
): Promise<CostUpdatePlan | null> {
  const outcome = await reviewInvoice(
    invoice.purchaseOrderId,
    storedValues(invoice),
    invoice.decisions,
    sources,
  );
  if (!outcome.ok) return null;
  const changes = acceptedCostChanges(outcome.review);
  const ids = [
    ...new Set(changes.map((c) => c.inventoryItemId).filter((id): id is string => id !== null)),
  ];
  const [current, shopCurrency] = await Promise.all([
    ids.length > 0 ? reads.unitCosts(ids) : Promise.resolve(new Map<string, Money | null>()),
    reads.shopCurrency(),
  ]);
  return planCostUpdates(changes, current, outcome.review.currency, shopCurrency);
}

export type CostUpdateSummary = {
  updated: { item: string; sku: string | null; from: string | null; to: string }[];
  skipped: { item: string; sku: string | null; reason: string }[];
  failed: { item: string; sku: string | null; reason: string }[];
};

export interface CostUpdateStore {
  get(id: string): Promise<(ReviewInvoice & { costsUpdatedAt: Date | null }) | null>;
  /**
   * Records the attempt in the audit log. `complete` marks the invoice's costs as updated, so the
   * button goes away; a partial failure leaves it, and a retry writes only what is still different.
   */
  recordCostUpdate(id: string, summary: CostUpdateSummary, complete: boolean): Promise<unknown>;
}

export type CostUpdateResult =
  | { ok: true; summary: CostUpdateSummary }
  | { ok: false; error: string; summary?: CostUpdateSummary };

/**
 * Writes the planned costs one item at a time. `write` returns Shopify's refusal message, or
 * null when the cost was saved.
 */
export async function updateCosts(
  store: CostUpdateStore,
  id: string,
  sources: ReviewSources,
  reads: CostReads,
  write: (inventoryItemId: string, cost: string) => Promise<string | null>,
): Promise<CostUpdateResult> {
  const invoice = await store.get(id);
  if (!invoice) return { ok: false, error: "The invoice was not found" };
  if (invoice.status !== "approved") {
    return { ok: false, error: "Approve the invoice before updating costs" };
  }
  if (invoice.costsUpdatedAt) {
    return { ok: false, error: "The costs from this invoice were already updated" };
  }
  const plan = await costUpdatePlan(invoice, sources, reads);
  if (!plan) return { ok: false, error: "The purchase order no longer exists in Shopify" };

  const summary: CostUpdateSummary = { updated: [], skipped: [], failed: [] };
  // A thrown error (Shopify unreachable, permission missing) stops the writes, but what was already
  // written is still recorded before the error is passed on.
  let thrown: unknown = null;
  for (const row of plan.rows) {
    if (row.state !== "update" || !row.inventoryItemId) {
      summary.skipped.push({ item: row.item, sku: row.sku, reason: stateNote(row.state) ?? "" });
      continue;
    }
    if (thrown !== null) {
      summary.failed.push({ item: row.item, sku: row.sku, reason: "Not attempted" });
      continue;
    }
    let refused: string | null;
    try {
      refused = await write(row.inventoryItemId, row.to);
    } catch (error) {
      thrown = error;
      refused = error instanceof Error ? error.message : "The update failed";
    }
    if (refused === null) {
      summary.updated.push({ item: row.item, sku: row.sku, from: row.current, to: row.to });
    } else {
      summary.failed.push({ item: row.item, sku: row.sku, reason: refused });
    }
  }
  const complete = summary.failed.length === 0;
  await store.recordCostUpdate(id, summary, complete);
  if (thrown !== null) throw thrown;
  if (!complete) {
    const names = summary.failed.map((f) => `${f.item}: ${f.reason}`).join("; ");
    return { ok: false, error: `Shopify refused some costs (${names}). Try again.`, summary };
  }
  return { ok: true, summary };
}
