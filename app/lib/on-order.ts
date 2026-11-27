// Stock that is ordered but not yet shipped, per inventory item (docs/architecture.md, "Reorder").
// Shopify's `incoming` inventory counts a purchase order's units only once they are on a shipment,
// so units still with the supplier are invisible to it. Reorder adds them back from here, or it
// would suggest ordering the same stock twice. Units in transit are left out: `incoming` has them.

import { deriveReceiving } from "./receiving.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

export interface OnOrderSource {
  order: PurchaseOrder;
  /** Every shipment made against the order (none for a draft). */
  shipments: readonly Shipment[];
}

export interface OnOrderEntry {
  inventoryItemId: string;
  /** Units ordered and not yet accepted, rejected or shipped, over all open orders. */
  units: number;
  /** The orders the units come from, so the screen can show where the number came from. */
  orders: { id: string; name: string; units: number }[];
}

/**
 * Sums, per inventory item, the units of placed purchase orders that are still with the supplier.
 * A draft order has ordered nothing yet; a line whose product was deleted can't be tied to an
 * item; rejected units count as arrived (the supplier sending replacements is a new order). An
 * item appears only when it has units on order.
 */
export function onOrderNotShipped(
  sources: readonly OnOrderSource[],
): Map<string, OnOrderEntry> {
  const result = new Map<string, OnOrderEntry>();
  for (const { order, shipments } of sources) {
    if (order.status !== "ORDERED") continue;
    const byItem = new Map<string, number>();
    for (const line of deriveReceiving(order, shipments).lines) {
      const itemId = line.line.inventoryItemId;
      if (itemId === null || line.notShipped <= 0) continue;
      byItem.set(itemId, (byItem.get(itemId) ?? 0) + line.notShipped);
    }
    for (const [inventoryItemId, units] of byItem) {
      const entry = result.get(inventoryItemId) ?? {
        inventoryItemId,
        units: 0,
        orders: [],
      };
      entry.units += units;
      entry.orders.push({ id: order.id, name: order.name, units });
      result.set(inventoryItemId, entry);
    }
  }
  return result;
}
