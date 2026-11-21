// Run: node --test app/lib/receiving.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { deriveReceiving } from "./receiving.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import type { Shipment, ShipmentStatus } from "./shopify/shipments.ts";

const item = (n: number) => `gid://shopify/InventoryItem/${n}`;

/** An order whose lines are [inventory item number or null, ordered quantity]. */
function order(
  lines: [number | null, number][],
  status: PurchaseOrder["status"] = "ORDERED",
): PurchaseOrder {
  return {
    id: "gid://shopify/InventoryPurchaseOrder/1",
    name: "#PO1",
    status,
    currency: "GBP",
    supplierName: "Acme Trading",
    createdAt: "2026-01-05T10:00:00Z",
    orderedAt: status === "DRAFT" ? null : "2026-01-06T09:00:00Z",
    lines: lines.map(([n, quantity], index) => ({
      id: `line-${index + 1}`,
      title: `Item ${n}`,
      variantTitle: null,
      supplierSku: null,
      inventoryItemId: n === null ? null : item(n),
      sku: null,
      quantity,
      unitCost: { amount: "2.50", currencyCode: "GBP" },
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

/** [accepted, rejected, inTransit, notShipped, overReceived, status] per line. */
const summary = (result: ReturnType<typeof deriveReceiving>) =>
  result.lines.map((l) => [
    l.accepted,
    l.rejected,
    l.inTransit,
    l.notShipped,
    l.overReceived,
    l.status,
  ]);

describe("deriveReceiving", () => {
  test("no shipments: nothing received", () => {
    const result = deriveReceiving(
      order([
        [1, 10],
        [2, 5],
      ]),
      [],
    );
    assert.equal(result.status, "not_received");
    assert.deepEqual(summary(result), [
      [0, 0, 0, 10, 0, "none"],
      [0, 0, 0, 5, 0, "none"],
    ]);
    assert.deepEqual(result.totals, {
      ordered: 15,
      accepted: 0,
      rejected: 0,
      inTransit: 0,
    });
    assert.deepEqual(result.unexpected, []);
  });

  test("a shipment in transit is not received yet", () => {
    const result = deriveReceiving(order([[1, 10]]), [
      shipment("IN_TRANSIT", [[1, 6, 0, 0]]),
    ]);
    assert.equal(result.status, "not_received");
    assert.deepEqual(summary(result), [[0, 0, 6, 4, 0, "in_transit"]]);
  });

  test("partial: some lines or some units have arrived", () => {
    const result = deriveReceiving(
      order([
        [1, 10],
        [2, 5],
      ]),
      [
        shipment("PARTIALLY_RECEIVED", [
          [1, 10, 4, 0],
          [2, 5, 5, 0],
        ]),
      ],
    );
    assert.equal(result.status, "partially_received");
    assert.deepEqual(summary(result), [
      [4, 0, 6, 0, 0, "partial"],
      [5, 0, 0, 0, 0, "received"],
    ]);
  });

  test("full: every line covered, although the order's own status is still ORDERED", () => {
    const po = order([
      [1, 10],
      [2, 5],
    ]);
    const result = deriveReceiving(po, [
      shipment("RECEIVED", [[1, 6, 6, 0]]),
      shipment("RECEIVED", [
        [1, 4, 4, 0],
        [2, 5, 5, 0],
      ]),
    ]);
    assert.equal(po.status, "ORDERED");
    assert.equal(result.status, "received");
    assert.deepEqual(summary(result), [
      [10, 0, 0, 0, 0, "received"],
      [5, 0, 0, 0, 0, "received"],
    ]);
  });

  test("rejected units count as arrived but are reported separately", () => {
    const result = deriveReceiving(
      order([
        [1, 10],
        [2, 5],
      ]),
      [
        shipment("RECEIVED", [
          [1, 10, 8, 2],
          [2, 5, 0, 5],
        ]),
      ],
    );
    assert.equal(result.status, "received");
    assert.deepEqual(summary(result), [
      [8, 2, 0, 0, 0, "received"],
      [0, 5, 0, 0, 0, "received"],
    ]);
    assert.deepEqual(result.totals, {
      ordered: 15,
      accepted: 8,
      rejected: 7,
      inTransit: 0,
    });
  });

  test("a draft order is a draft whatever its shipments say", () => {
    const result = deriveReceiving(order([[1, 10]], "DRAFT"), [
      shipment("RECEIVED", [[1, 10, 10, 0]]),
    ]);
    assert.equal(result.status, "draft");
  });

  test("draft shipments are ignored", () => {
    const result = deriveReceiving(order([[1, 10]]), [
      shipment("DRAFT", [[1, 10, 0, 0]]),
    ]);
    assert.equal(result.status, "not_received");
    assert.deepEqual(summary(result), [[0, 0, 0, 10, 0, "none"]]);
  });

  test("over-delivery is shown on the line, not hidden", () => {
    const result = deriveReceiving(order([[1, 10]]), [
      shipment("RECEIVED", [[1, 12, 12, 0]]),
    ]);
    assert.equal(result.status, "received");
    assert.deepEqual(summary(result), [[12, 0, 0, 0, 2, "received"]]);
  });

  test("the same item on two lines: units fill the lines in order", () => {
    const twoLines = order([
      [1, 10],
      [2, 3],
      [1, 5],
    ]);

    const partial = deriveReceiving(twoLines, [
      shipment("PARTIALLY_RECEIVED", [[1, 15, 12, 0]]),
    ]);
    assert.deepEqual(summary(partial), [
      [10, 0, 0, 0, 0, "received"],
      [0, 0, 0, 3, 0, "none"],
      [2, 0, 3, 0, 0, "partial"],
    ]);
    assert.equal(partial.status, "partially_received");

    const surplus = deriveReceiving(twoLines, [
      shipment("RECEIVED", [[1, 18, 17, 1]]),
    ]);
    assert.deepEqual(summary(surplus), [
      [10, 0, 0, 0, 0, "received"],
      [0, 0, 0, 3, 0, "none"],
      [7, 1, 0, 0, 2, "received"],
    ]);
    // Every unit on the shipments is accounted for exactly once.
    assert.equal(surplus.totals.accepted, 17);
    assert.equal(surplus.totals.rejected, 1);
  });

  test("items that arrived but were never ordered are listed as unexpected", () => {
    const result = deriveReceiving(order([[1, 10]]), [
      shipment("RECEIVED", [
        [1, 10, 10, 0],
        [9, 3, 2, 1],
      ]),
    ]);
    assert.equal(result.status, "received");
    assert.deepEqual(result.unexpected, [
      { inventoryItemId: item(9), accepted: 2, rejected: 1, inTransit: 0 },
    ]);
  });

  test("a line whose product was deleted cannot be matched and keeps the order open", () => {
    const result = deriveReceiving(
      order([
        [1, 10],
        [null, 4],
      ]),
      [shipment("RECEIVED", [[1, 10, 10, 0]])],
    );
    assert.equal(result.lines[1].matchable, false);
    assert.deepEqual(summary(result)[1], [0, 0, 0, 4, 0, "none"]);
    assert.equal(result.status, "partially_received");
  });

  test("an order with no lines, or only zero-quantity lines, is never 'received'", () => {
    assert.equal(deriveReceiving(order([]), []).status, "not_received");
    const zero = deriveReceiving(order([[1, 0]]), []);
    assert.equal(zero.status, "not_received");
    assert.deepEqual(summary(zero), [[0, 0, 0, 0, 0, "none"]]);
  });
});
