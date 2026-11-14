// Builds the data for the purchase orders page: newest orders first, a page at a time, each
// with its receiving state. Shipments are only fetched for the orders on the requested page.

import { deriveReceiving } from "./receiving.ts";
import type { LineReceivingStatus, OrderReceivingStatus } from "./receiving.ts";
import {
  ShopifyAccessError,
  ShopifyApiError,
  ShopifyLimitError,
  ShopifyThrottledError,
} from "./shopify/client.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

export const ORDERS_PER_PAGE = 20;

export interface PurchaseOrderLineRow {
  id: string;
  title: string;
  supplierSku: string | null;
  /** e.g. "2.50 GBP". Kept as Shopify's decimal string; never parsed to a float. */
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

/** Why the page could not be loaded, in terms the page can explain to the merchant. */
export type LoadProblem = "access" | "throttled" | "limit" | "shopify";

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
  listOrders: () => Promise<PurchaseOrder[]>;
  listShipments: (purchaseOrderId: string) => Promise<Shipment[]>;
}

/** Reads `?page=` defensively: anything that is not a positive whole number means page 1. */
export function parsePage(value: string | null): number {
  if (value === null || !/^\d{1,6}$/.test(value)) return 1;
  return Math.max(Number(value), 1);
}

function toRow(order: PurchaseOrder, shipments: Shipment[]): PurchaseOrderRow {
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
      title:
        [entry.line.title, entry.line.variantTitle]
          .filter((part) => part !== null && part !== "")
          .join(" · ") || "Untitled item",
      supplierSku: entry.line.supplierSku,
      unitCost: entry.line.unitCost
        ? `${entry.line.unitCost.amount} ${entry.line.unitCost.currencyCode}`
        : null,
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

function problemOf(error: ShopifyApiError): LoadProblem {
  if (error instanceof ShopifyAccessError) return "access";
  if (error instanceof ShopifyThrottledError) return "throttled";
  if (error instanceof ShopifyLimitError) return "limit";
  return "shopify";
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
  try {
    const all = await sources.listOrders();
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

    const orders: PurchaseOrderRow[] = [];
    for (const order of visible) {
      // A draft has not been sent to the supplier, so it has nothing to receive.
      const shipments =
        order.status === "DRAFT" ? [] : await sources.listShipments(order.id);
      orders.push(toRow(order, shipments));
    }
    return { ok: true, orders, page, pageCount, totalOrders: all.length };
  } catch (error) {
    if (error instanceof ShopifyApiError) {
      return { ok: false, problem: problemOf(error) };
    }
    throw error;
  }
}
