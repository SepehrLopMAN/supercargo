// Builds the data for the purchase orders page: newest orders first, a page at a time, each
// with its receiving state. The list of orders is read without lines; lines and shipments are
// only fetched for the orders on the requested page.

import { deriveReceiving } from "./receiving.ts";
import type { LineReceivingStatus, OrderReceivingStatus } from "./receiving.ts";
import { problemOf } from "./load-problem.ts";
import { itemTitle } from "./item-title.ts";
import type { LoadProblem, ReportLoadFailure } from "./load-problem.ts";
import { formatMoney } from "./money.ts";
import { ShopifyApiError } from "./shopify/client.ts";
import type {
  PurchaseOrder,
  PurchaseOrderSummary,
} from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

export const ORDERS_PER_PAGE = 20;

export interface PurchaseOrderLineRow {
  id: string;
  title: string;
  supplierSku: string | null;
  /** e.g. "2.50 GBP": Shopify's decimal string padded to the currency's decimals, never a float. */
  unitCost: string | null;
  ordered: number;
  accepted: number;
  rejected: number;
  inTransit: number;
  notShipped: number;
  overReceived: number;
  status: LineReceivingStatus;
  matchable: boolean;
}

export interface PurchaseOrderRow {
  id: string;
  name: string;
  supplierName: string | null;
  /** YYYY-MM-DD: the day the order was placed, or created if it is still a draft. */
  date: string;
  status: OrderReceivingStatus;
  totals: {
    ordered: number;
    accepted: number;
    rejected: number;
    inTransit: number;
  };
  lines: PurchaseOrderLineRow[];
  /** Number of items that arrived on this order's shipments without being on the order. */
  unexpectedItems: number;
}

export type { LoadProblem };

export type PurchaseOrdersPage =
  | {
      ok: true;
      orders: PurchaseOrderRow[];
      page: number;
      pageCount: number;
      totalOrders: number;
    }
  | { ok: false; problem: LoadProblem };

export interface PurchaseOrderSources {
  /** Every order, without lines. */
  listSummaries: () => Promise<PurchaseOrderSummary[]>;
  /** The given orders with their lines; deleted ones are left out. */
  getOrders: (ids: string[]) => Promise<PurchaseOrder[]>;
  listShipments: (purchaseOrderId: string) => Promise<Shipment[]>;
  /** Told the receiving state of the placed orders shown, so the home page can reuse it. */
  recordRows?: (rows: PurchaseOrderRow[]) => Promise<void>;
  /** Told about a Shopify failure before it becomes `{ ok: false }`. */
  reportFailure?: ReportLoadFailure;
}

/**
 * How much of an order has arrived, in words: "13 of 16 units accepted, 1 rejected, 2 in transit".
 * Rejected and in-transit counts are only mentioned when they are above zero.
 */
export function receivedSummary(totals: PurchaseOrderRow["totals"]): string {
  const parts = [`${totals.accepted} of ${totals.ordered} units accepted`];
  if (totals.rejected > 0) parts.push(`${totals.rejected} rejected`);
  if (totals.inTransit > 0) parts.push(`${totals.inTransit} in transit`);
  return parts.join(", ");
}

/** Reads `?page=` defensively: anything that is not a positive whole number means page 1. */
export function parsePage(value: string | null): number {
  if (value === null || !/^\d{1,6}$/.test(value)) return 1;
  return Math.max(Number(value), 1);
}

/** An order and its shipments as one row of the page. */
export function toRow(
  order: PurchaseOrder,
  shipments: Shipment[],
): PurchaseOrderRow {
  const receiving = deriveReceiving(order, shipments);
  return {
    id: order.id,
    name: order.name,
    supplierName: order.supplierName,
    date: (order.orderedAt ?? order.createdAt).slice(0, 10),
    status: receiving.status,
    totals: receiving.totals,
    unexpectedItems: receiving.unexpected.length,
    lines: receiving.lines.map((entry) => ({
      id: entry.line.id,
      title: itemTitle(entry.line.title, entry.line.variantTitle),
      supplierSku: entry.line.supplierSku,
      unitCost: entry.line.unitCost ? formatMoney(entry.line.unitCost) : null,
      ordered: entry.ordered,
      accepted: entry.accepted,
      rejected: entry.rejected,
      inTransit: entry.inTransit,
      notShipped: entry.notShipped,
      overReceived: entry.overReceived,
      status: entry.status,
      matchable: entry.matchable,
    })),
  };
}

/**
 * Loads one page of purchase orders. A Shopify API failure becomes `{ ok: false }` so the page
 * can show it; anything else (including the Response Shopify's client throws to restart
 * authentication) is rethrown.
 */
export async function loadPurchaseOrdersPage(
  sources: PurchaseOrderSources,
  requestedPage: number,
): Promise<PurchaseOrdersPage> {
  // What is being read when a failure happens, for the report.
  let reading = "purchase orders";
  try {
    const all = await sources.listSummaries();
    // ISO timestamps sort correctly as strings.
    const newestFirst = [...all].sort((a, b) =>
      (b.orderedAt ?? b.createdAt).localeCompare(a.orderedAt ?? a.createdAt),
    );
    const pageCount = Math.max(Math.ceil(all.length / ORDERS_PER_PAGE), 1);
    const page = Math.min(Math.max(requestedPage, 1), pageCount);
    const visible = newestFirst.slice(
      (page - 1) * ORDERS_PER_PAGE,
      page * ORDERS_PER_PAGE,
    );

    reading = "purchase order lines";
    const byId = new Map(
      (await sources.getOrders(visible.map((order) => order.id))).map(
        (order) => [order.id, order],
      ),
    );
    const orders: PurchaseOrderRow[] = [];
    for (const summary of visible) {
      // Deleted since the list was read: left out.
      const order = byId.get(summary.id);
      if (!order) continue;
      // A draft has not been sent to the supplier, so it has nothing to receive.
      reading = `shipments of purchase order ${order.name}`;
      const shipments =
        order.status === "DRAFT" ? [] : await sources.listShipments(order.id);
      orders.push(toRow(order, shipments));
    }
    await sources.recordRows?.(orders);
    return { ok: true, orders, page, pageCount, totalOrders: all.length };
  } catch (error) {
    if (error instanceof ShopifyApiError) {
      sources.reportFailure?.(reading, error);
      return { ok: false, problem: problemOf(error) };
    }
    throw error;
  }
}
