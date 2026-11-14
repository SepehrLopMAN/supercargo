// Works out how much of a purchase order has been received.
//
// Shopify does not store this on the purchase order: its status is only DRAFT or ORDERED, and
// a fully received order stays ORDERED. The quantities live on the lines of the shipments made
// against the order, keyed by inventory item. This module joins the two. Pure functions only.

import type {
  PurchaseOrder,
  PurchaseOrderLine,
} from "./shopify/purchase-orders.ts";
import { receivedByInventoryItem } from "./shopify/shipments.ts";
import type { Shipment } from "./shopify/shipments.ts";

export type LineReceivingStatus =
  /** Nothing accepted, rejected or on its way. */
  | "none"
  /** Nothing has arrived yet, but units are on a shipment. */
  | "in_transit"
  /** Some units have been accepted or rejected, fewer than were ordered. */
  | "partial"
  /** Accepted plus rejected covers the ordered quantity. */
  | "received";

export interface LineReceiving {
  line: PurchaseOrderLine;
  ordered: number;
  /** Units received in good condition. */
  accepted: number;
  /** Units received and refused (damaged, wrong item). */
  rejected: number;
  /** Units on a shipment that have not been checked in yet. */
  inTransit: number;
  /** Units not accepted, rejected or in transit: still with the supplier. Never negative. */
  notShipped: number;
  /** Units accepted beyond what was ordered. 0 unless the supplier over-delivered. */
  overReceived: number;
  status: LineReceivingStatus;
  /** False when the product was deleted: the line can no longer be matched to shipments. */
  matchable: boolean;
}

export type OrderReceivingStatus =
  /** The order has not been placed yet; receiving does not apply. */
  "draft" | "not_received" | "partially_received" | "received";

export interface UnexpectedReceipt {
  inventoryItemId: string;
  accepted: number;
  rejected: number;
  inTransit: number;
}

export interface OrderReceiving {
  status: OrderReceivingStatus;
  lines: LineReceiving[];
  /** Items that arrived on this order's shipments but are not on the order. */
  unexpected: UnexpectedReceipt[];
  totals: {
    ordered: number;
    accepted: number;
    rejected: number;
    inTransit: number;
  };
}

interface Pool {
  accepted: number;
  rejected: number;
  inTransit: number;
}

/** Takes up to `wanted` units out of `pool[key]` and returns how many it took. */
function take(pool: Pool, key: keyof Pool, wanted: number): number {
  const taken = Math.min(pool[key], Math.max(wanted, 0));
  pool[key] -= taken;
  return taken;
}

function lineStatus(
  ordered: number,
  accepted: number,
  rejected: number,
  inTransit: number,
): LineReceivingStatus {
  const arrived = accepted + rejected;
  if (ordered > 0 && arrived >= ordered) return "received";
  if (arrived > 0) return "partial";
  if (inTransit > 0) return "in_transit";
  return "none";
}

/**
 * Joins a purchase order with its shipments.
 *
 * Shipment lines carry an inventory item, not a purchase order line. When an order lists the
 * same item on more than one line, the received units are allocated to those lines in order:
 * each line is filled up to its ordered quantity before the next one gets anything, and any
 * surplus goes to the last of them as over-received.
 */
export function deriveReceiving(
  order: PurchaseOrder,
  shipments: readonly Shipment[],
): OrderReceiving {
  const pools = new Map<string, Pool>();
  for (const [itemId, totals] of receivedByInventoryItem(shipments)) {
    pools.set(itemId, {
      accepted: totals.accepted,
      rejected: totals.rejected,
      inTransit: totals.unreceived,
    });
  }

  const lastLineOfItem = new Map<string, number>();
  order.lines.forEach((line, index) => {
    if (line.inventoryItemId !== null) {
      lastLineOfItem.set(line.inventoryItemId, index);
    }
  });

  const lines = order.lines.map((line, index): LineReceiving => {
    const ordered = line.quantity;
    const pool =
      line.inventoryItemId === null
        ? undefined
        : pools.get(line.inventoryItemId);
    let accepted = 0;
    let rejected = 0;
    let inTransit = 0;
    let overReceived = 0;

    if (pool) {
      accepted = take(pool, "accepted", ordered);
      rejected = take(pool, "rejected", ordered - accepted);
      inTransit = take(pool, "inTransit", ordered - accepted - rejected);
      if (lastLineOfItem.get(line.inventoryItemId as string) === index) {
        // Whatever is left for this item belongs to no other line.
        overReceived = pool.accepted;
        accepted += take(pool, "accepted", pool.accepted);
        rejected += take(pool, "rejected", pool.rejected);
        inTransit += take(pool, "inTransit", pool.inTransit);
      }
    }

    return {
      line,
      ordered,
      accepted,
      rejected,
      inTransit,
      notShipped: Math.max(ordered - accepted - rejected - inTransit, 0),
      overReceived,
      status: lineStatus(ordered, accepted, rejected, inTransit),
      matchable: line.inventoryItemId !== null,
    };
  });

  const onOrder = new Set(lastLineOfItem.keys());
  const unexpected: UnexpectedReceipt[] = [];
  for (const [inventoryItemId, pool] of pools) {
    if (onOrder.has(inventoryItemId)) continue;
    if (pool.accepted + pool.rejected + pool.inTransit === 0) continue;
    unexpected.push({ inventoryItemId, ...pool });
  }

  const totals = { ordered: 0, accepted: 0, rejected: 0, inTransit: 0 };
  for (const entry of lines) {
    totals.ordered += entry.ordered;
    totals.accepted += entry.accepted;
    totals.rejected += entry.rejected;
    totals.inTransit += entry.inTransit;
  }

  return { status: orderStatus(order, lines), lines, unexpected, totals };
}

function orderStatus(
  order: PurchaseOrder,
  lines: readonly LineReceiving[],
): OrderReceivingStatus {
  if (order.status === "DRAFT") return "draft";
  const counted = lines.filter((entry) => entry.ordered > 0);
  if (counted.length > 0 && counted.every((e) => e.status === "received")) {
    return "received";
  }
  if (lines.some((e) => e.accepted + e.rejected > 0)) {
    return "partially_received";
  }
  return "not_received";
}
