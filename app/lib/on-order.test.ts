// Run: node --test app/lib/on-order.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { onOrderNotShipped } from "./on-order.ts";
import type { OnOrderSource } from "./on-order.ts";
import { suggestReorder } from "./reorder.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import type { Shipment, ShipmentStatus } from "./shopify/shipments.ts";

const item = (n: number) => `gid://shopify/InventoryItem/${n}`;

/** An order whose lines are [inventory item number or null, ordered quantity]. */
function order(
  n: number,
  lines: [number | null, number][],
  status: PurchaseOrder["status"] = "ORDERED",
): PurchaseOrder {
  return {
    id: `gid://shopify/InventoryPurchaseOrder/${n}`,
    name: `#PO${n}`,
    status,
    currency: "EUR",
    supplierName: "Kestrel Supply Inc.",
    createdAt: "2026-03-02T10:00:00Z",
    orderedAt: status === "DRAFT" ? null : "2026-03-03T09:00:00Z",
    lines: lines.map(([itemNo, quantity], index) => ({
      id: `po${n}-line-${index + 1}`,
      title: `Item ${itemNo}`,
      variantTitle: null,
      supplierSku: null,
      inventoryItemId: itemNo === null ? null : item(itemNo),
      sku: null,
      quantity,
      unitCost: { amount: "1.20", currencyCode: "EUR" },
    })),
  };
}

/** A shipment whose lines are [inventory item number, shipped, accepted, rejected]. */
function shipment(
  status: ShipmentStatus,
  lines: [number, number, number, number][],
): Shipment {
  return {
    id: "gid://shopify/InventoryShipment/1",
    name: "#S1",
    status,
    transferId: "gid://shopify/InventoryTransfer/1",
    lines: lines.map(([n, quantity, accepted, rejected]) => ({
      id: `shipment-line-${n}`,
      inventoryItemId: item(n),
      quantity,
      accepted,
      rejected,
      unreceived: quantity - accepted - rejected,
    })),
  };
}

const units = (sources: OnOrderSource[]) =>
  Object.fromEntries(
    [...onOrderNotShipped(sources).values()].map((e) => [e.inventoryItemId, e.units]),
  );

describe("onOrderNotShipped", () => {
  test("no transfer yet: the full ordered quantity is on order", () => {
    assert.deepEqual(units([{ order: order(1, [[1, 10]]), shipments: [] }]), {
      [item(1)]: 10,
    });
  });

  test("fully received: nothing on order, and the item is left out", () => {
    const shipments = [shipment("RECEIVED", [[1, 10, 10, 0]])];
    assert.deepEqual(units([{ order: order(1, [[1, 10]]), shipments }]), {});
  });

  test("partly shipped: 10 ordered, 6 shipped leaves 4 (the 6 are Shopify's incoming)", () => {
    const shipments = [shipment("IN_TRANSIT", [[1, 6, 0, 0]])];
    assert.deepEqual(units([{ order: order(1, [[1, 10]]), shipments }]), {
      [item(1)]: 4,
    });
  });

  test("partly received with some rejected: rejected units count as arrived", () => {
    const shipments = [shipment("PARTIALLY_RECEIVED", [[1, 7, 5, 2]])];
    assert.deepEqual(units([{ order: order(1, [[1, 10]]), shipments }]), {
      [item(1)]: 3,
    });
  });

  test("a draft shipment hasn't left the supplier: its units are still on order", () => {
    const shipments = [shipment("DRAFT", [[1, 6, 0, 0]])];
    assert.deepEqual(units([{ order: order(1, [[1, 10]]), shipments }]), {
      [item(1)]: 10,
    });
  });

  test("a draft order has ordered nothing yet", () => {
    assert.deepEqual(
      units([{ order: order(1, [[1, 10]], "DRAFT"), shipments: [] }]),
      {},
    );
  });

  test("two open orders are summed, and each order's share is listed", () => {
    const result = onOrderNotShipped([
      { order: order(1, [[1, 10], [2, 5]]), shipments: [shipment("IN_TRANSIT", [[1, 6, 0, 0]])] },
      { order: order(2, [[1, 8]]), shipments: [] },
    ]);
    assert.deepEqual(result.get(item(1)), {
      inventoryItemId: item(1),
      units: 12,
      orders: [
        { id: "gid://shopify/InventoryPurchaseOrder/1", name: "#PO1", units: 4 },
        { id: "gid://shopify/InventoryPurchaseOrder/2", name: "#PO2", units: 8 },
      ],
    });
    assert.equal(result.get(item(2))?.units, 5);
  });

  test("one item on two lines of an order is one entry for that order", () => {
    const result = onOrderNotShipped([
      { order: order(1, [[1, 4], [1, 6]]), shipments: [shipment("IN_TRANSIT", [[1, 5, 0, 0]])] },
    ]);
    assert.deepEqual(result.get(item(1))?.orders, [
      { id: "gid://shopify/InventoryPurchaseOrder/1", name: "#PO1", units: 5 },
    ]);
  });

  test("an over-delivery on one order doesn't cancel what another still owes", () => {
    const result = onOrderNotShipped([
      { order: order(1, [[1, 10]]), shipments: [shipment("RECEIVED", [[1, 12, 12, 0]])] },
      { order: order(2, [[1, 5]]), shipments: [] },
    ]);
    assert.equal(result.get(item(1))?.units, 5);
  });

  test("a line whose product was deleted is left out", () => {
    assert.deepEqual(units([{ order: order(1, [[null, 10]]), shipments: [] }]), {});
  });

  test("no orders: nothing on order", () => {
    assert.equal(onOrderNotShipped([]).size, 0);
  });
});

describe("reorder with stock on order", () => {
  test("units still with the supplier lower the suggestion, so nothing is ordered twice", () => {
    const base = { unitsSold: 42, windowDays: 30, onHand: 20, incoming: 12, leadTimeDays: 14, coverDays: 30 };
    assert.equal(suggestReorder({ ...base, onOrder: 0 }).suggested, 30);
    const onOrder = units([
      { order: order(1, [[1, 30]]), shipments: [shipment("IN_TRANSIT", [[1, 12, 0, 0]])] },
    ])[item(1)];
    assert.equal(onOrder, 18);
    assert.equal(suggestReorder({ ...base, onOrder }).suggested, 12);
  });
});
