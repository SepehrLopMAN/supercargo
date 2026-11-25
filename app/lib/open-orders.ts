// Finds the placed purchase orders that are still waiting for stock, of any age, with a bounded
// number of Shopify queries per page load.
//
// A purchase order's receiving state is not stored in Shopify: it is worked out from the
// order's lines and its shipments, which costs a few queries per order. So the app remembers
// the result of each check (`PurchaseOrderCheck`) and, on each load, checks only a few orders:
//
// 1. orders it has never checked, newest first, so an older open order is found within a few
//    loads, and the number still unchecked is shown until then;
// 2. orders last seen waiting, the longest unchecked first, so their totals stay current;
// 3. orders last seen settled (received, or with nothing the app can follow) whose check is
//    older than SETTLED_RECHECK_DAYS, in case one was reopened, e.g. by a new transfer.
//
// Half of the budget goes to waiting orders first, so a store's first visits, with many orders
// never checked, still refresh the orders already known to be open.

import { problemOf } from "./load-problem.ts";
import type { LoadProblem, ReportLoadFailure } from "./load-problem.ts";
import { toRow } from "./purchase-orders-page.ts";
import type { PurchaseOrderRow } from "./purchase-orders-page.ts";
import { ShopifyApiError } from "./shopify/client.ts";
import type {
  PurchaseOrder,
  PurchaseOrderSummary,
} from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

/** Orders whose receiving state is worked out per load. Each costs about three queries. */
export const CHECKS_PER_LOAD = 20;
/** A settled order is checked again after this many days. */
export const SETTLED_RECHECK_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export type CheckState = "waiting" | "settled";

/** What is remembered about an order from its last check. */
export interface StoredCheck {
  purchaseOrderId: string;
  state: string;
  name: string;
  supplierName: string | null;
  date: string;
  ordered: number;
  accepted: number;
  rejected: number;
  inTransit: number;
  checkedAt: Date;
}

export interface OrderCheck {
  purchaseOrderId: string;
  state: CheckState;
  name: string;
  supplierName: string | null;
  date: string;
  totals: PurchaseOrderRow["totals"];
}

export interface OpenOrder {
  id: string;
  name: string;
  supplierName: string | null;
  /** YYYY-MM-DD: the day the order was placed. */
  date: string;
  status: "not_received" | "partially_received";
  totals: PurchaseOrderRow["totals"];
}

/**
 * True when a placed order still has stock to come that the app can follow.
 *
 * Only lines that can be matched to shipments count. A line whose product was deleted can
 * never be matched, and an order without quantities has nothing to receive: listing either
 * would keep the order on the home page forever.
 */
export function waitingForStock(order: PurchaseOrderRow): boolean {
  if (order.status === "draft") return false;
  return order.lines.some(
    (line) =>
      line.matchable &&
      line.ordered > 0 &&
      line.accepted + line.rejected < line.ordered,
  );
}

/** Longest name or supplier name remembered; the stored check refuses longer ones. */
export const MAX_REMEMBERED_TEXT = 255;

/**
 * The result of checking an order, as it is remembered. Names come from Shopify, so they are
 * cut to what can be stored rather than failing the page that found them.
 */
export function toOrderCheck(row: PurchaseOrderRow): OrderCheck {
  return {
    purchaseOrderId: row.id,
    state: waitingForStock(row) ? "waiting" : "settled",
    name: row.name.slice(0, MAX_REMEMBERED_TEXT),
    supplierName: row.supplierName?.slice(0, MAX_REMEMBERED_TEXT) ?? null,
    date: row.date,
    totals: row.totals,
  };
}

export interface CheckPlan {
  /** Orders to check now, at most the budget. */
  check: string[];
  /** Remembered orders that are gone from Shopify or back to draft. */
  forget: string[];
  /** Placed orders never checked, and not checked now either. */
  unchecked: number;
}

function placedAt(order: PurchaseOrderSummary): string {
  return order.orderedAt ?? order.createdAt;
}

/** Chooses which orders to check on this load (see the rules at the top of the file). */
export function planChecks(
  summaries: readonly PurchaseOrderSummary[],
  stored: readonly StoredCheck[],
  now: Date,
  budget: number = CHECKS_PER_LOAD,
): CheckPlan {
  const placed = new Map(
    summaries
      .filter((order) => order.status === "ORDERED")
      .map((order) => [order.id, order]),
  );
  const known = new Map<string, StoredCheck>();
  const forget: string[] = [];
  for (const check of stored) {
    if (placed.has(check.purchaseOrderId)) {
      known.set(check.purchaseOrderId, check);
    } else {
      forget.push(check.purchaseOrderId);
    }
  }

  const stalestFirst = (a: StoredCheck, b: StoredCheck) =>
    a.checkedAt.getTime() - b.checkedAt.getTime() ||
    a.purchaseOrderId.localeCompare(b.purchaseOrderId);
  const recheckBefore = now.getTime() - SETTLED_RECHECK_DAYS * DAY_MS;

  const unknown = [...placed.values()]
    .filter((order) => !known.has(order.id))
    // ISO timestamps sort correctly as strings.
    .sort((a, b) => placedAt(b).localeCompare(placedAt(a)))
    .map((order) => order.id);
  const waiting = [...known.values()]
    .filter((check) => check.state !== "settled")
    .sort(stalestFirst)
    .map((check) => check.purchaseOrderId);
  const settledDue = [...known.values()]
    .filter(
      (check) =>
        check.state === "settled" && check.checkedAt.getTime() <= recheckBefore,
    )
    .sort(stalestFirst)
    .map((check) => check.purchaseOrderId);

  const limit = Math.max(Math.floor(budget), 0);
  const firstWaiting = waiting.slice(0, Math.floor(limit / 2));
  const check = [
    ...firstWaiting,
    ...unknown,
    ...waiting.slice(firstWaiting.length),
    ...settledDue,
  ].slice(0, limit);
  const chosen = new Set(check);
  return {
    check,
    forget,
    unchecked: unknown.filter((id) => !chosen.has(id)).length,
  };
}

export type OpenOrdersResult =
  | {
      ok: true;
      /** Placed orders waiting for stock, newest first. */
      openOrders: OpenOrder[];
      /** Placed orders whose state is known after this load. */
      checked: number;
      /** Placed orders never checked yet. Above zero, "no open orders" is not known. */
      unchecked: number;
    }
  | { ok: false; problem: LoadProblem };

export interface OpenOrderSources {
  listSummaries: () => Promise<PurchaseOrderSummary[]>;
  getOrders: (ids: string[]) => Promise<PurchaseOrder[]>;
  listShipments: (purchaseOrderId: string) => Promise<Shipment[]>;
  listChecks: () => Promise<StoredCheck[]>;
  recordChecks: (checks: OrderCheck[]) => Promise<void>;
  forgetChecks: (purchaseOrderIds: string[]) => Promise<unknown>;
  reportFailure?: ReportLoadFailure;
  now?: () => Date;
}

function fromStored(check: StoredCheck): OrderCheck {
  return {
    purchaseOrderId: check.purchaseOrderId,
    state: check.state === "settled" ? "settled" : "waiting",
    name: check.name,
    supplierName: check.supplierName,
    date: check.date,
    totals: {
      ordered: check.ordered,
      accepted: check.accepted,
      rejected: check.rejected,
      inTransit: check.inTransit,
    },
  };
}

/**
 * Checks this load's share of the orders, remembers the results and lists every placed order
 * last seen waiting. A Shopify failure becomes `{ ok: false }`; the checks finished before it
 * are still remembered. Anything else is rethrown.
 */
export async function loadOpenOrders(
  sources: OpenOrderSources,
): Promise<OpenOrdersResult> {
  const now = sources.now?.() ?? new Date();
  let reading = "purchase orders";
  const fresh: OrderCheck[] = [];
  const gone: string[] = [];
  try {
    const [summaries, stored] = await Promise.all([
      sources.listSummaries(),
      sources.listChecks(),
    ]);
    const plan = planChecks(summaries, stored, now);
    gone.push(...plan.forget);

    try {
      reading = "purchase orders to check";
      const orders = await sources.getOrders(plan.check);
      const found = new Set(orders.map((order) => order.id));
      gone.push(...plan.check.filter((id) => !found.has(id)));
      for (const order of orders) {
        // Listed as placed a moment ago; skip it if it is a draft now.
        if (order.status !== "ORDERED") {
          gone.push(order.id);
          continue;
        }
        reading = `shipments of purchase order ${order.name}`;
        const shipments = await sources.listShipments(order.id);
        fresh.push(toOrderCheck(toRow(order, shipments)));
      }
    } finally {
      await sources.recordChecks(fresh);
      await sources.forgetChecks(gone);
    }

    const latest = new Map(
      stored.map((check) => [check.purchaseOrderId, fromStored(check)]),
    );
    for (const id of gone) latest.delete(id);
    for (const check of fresh) latest.set(check.purchaseOrderId, check);

    const placedIds = new Set(
      summaries
        .filter((order) => order.status === "ORDERED")
        .map((order) => order.id),
    );
    const known = [...latest.values()].filter((check) =>
      placedIds.has(check.purchaseOrderId),
    );
    const openOrders = known
      .filter((check) => check.state === "waiting")
      .sort(
        (a, b) => b.date.localeCompare(a.date) || b.name.localeCompare(a.name),
      )
      .map((check): OpenOrder => ({
        id: check.purchaseOrderId,
        name: check.name,
        supplierName: check.supplierName,
        date: check.date,
        status:
          check.totals.accepted + check.totals.rejected > 0
            ? "partially_received"
            : "not_received",
        totals: check.totals,
      }));
    return {
      ok: true,
      openOrders,
      checked: known.length,
      unchecked: plan.unchecked,
    };
  } catch (error) {
    if (error instanceof ShopifyApiError) {
      sources.reportFailure?.(reading, error);
      return { ok: false, problem: problemOf(error) };
    }
    throw error;
  }
}

/** What to remember from rows the purchase orders page built: its placed orders. */
export function checksFromRows(
  rows: readonly PurchaseOrderRow[],
): OrderCheck[] {
  return rows.filter((row) => row.status !== "draft").map(toOrderCheck);
}
