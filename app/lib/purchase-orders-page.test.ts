// Run: node --test app/lib/purchase-orders-page.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  ORDERS_PER_PAGE,
  loadPurchaseOrdersPage,
  parsePage,
  receivedSummary,
} from "./purchase-orders-page.ts";
import type { PurchaseOrderRow } from "./purchase-orders-page.ts";
import {
  ShopifyAccessError,
  ShopifyGraphqlError,
  ShopifyLimitError,
  ShopifyThrottledError,
} from "./shopify/client.ts";
import type {
  PurchaseOrder,
  PurchaseOrderSummary,
} from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

const ITEM = "gid://shopify/InventoryItem/1";

function order(
  n: number,
  overrides: Partial<PurchaseOrder> = {},
): PurchaseOrder {
  const day = String((n % 28) + 1).padStart(2, "0");
  return {
    id: `gid://shopify/InventoryPurchaseOrder/${n}`,
    name: `#PO${n}`,
    status: "ORDERED",
    currency: "GBP",
    supplierName: "Acme Trading",
    createdAt: `2026-01-${day}T08:00:00Z`,
    orderedAt: `2026-01-${day}T09:00:00Z`,
    lines: [
      {
        id: `line-${n}`,
        title: "Mug",
        variantTitle: "Blue",
        supplierSku: "AC-100",
        inventoryItemId: ITEM,
        sku: null,
        quantity: 10,
        unitCost: { amount: "2.50", currencyCode: "GBP" },
      },
    ],
    ...overrides,
  };
}

const received = (accepted: number, rejected = 0): Shipment => ({
  id: "gid://shopify/InventoryShipment/1",
  name: "#S1",
  status: "RECEIVED",
  transferId: "gid://shopify/InventoryTransfer/1",
  lines: [
    {
      id: "shipment-line-1",
      inventoryItemId: ITEM,
      quantity: accepted + rejected,
      accepted,
      rejected,
      unreceived: 0,
    },
  ],
});

/** An order as the list read returns it: without its lines. */
function withoutLines(order: PurchaseOrder): PurchaseOrderSummary {
  return {
    id: order.id,
    name: order.name,
    status: order.status,
    currency: order.currency,
    supplierName: order.supplierName,
    createdAt: order.createdAt,
    orderedAt: order.orderedAt,
  };
}

function sources(
  orders: PurchaseOrder[],
  shipments: Record<string, Shipment[]> = {},
) {
  const shipmentCalls: string[] = [];
  const orderCalls: string[][] = [];
  const recorded: PurchaseOrderRow[][] = [];
  return {
    shipmentCalls,
    orderCalls,
    recorded,
    ...listedAs(orders),
    getOrders: async (ids: string[]) => {
      orderCalls.push(ids);
      return orders.filter((order) => ids.includes(order.id));
    },
    listShipments: async (id: string) => {
      shipmentCalls.push(id);
      return shipments[id] ?? [];
    },
    recordRows: async (rows: PurchaseOrderRow[]) => {
      recorded.push(rows);
    },
  };
}

/** The list read: the orders without their lines. */
function listedAs(orders: PurchaseOrder[]) {
  return {
    listSummaries: async () => orders.map(withoutLines),
  };
}

describe("loadPurchaseOrdersPage", () => {
  test("no purchase orders: an empty first page", async () => {
    const page = await loadPurchaseOrdersPage(sources([]), 1);
    assert.deepEqual(page, {
      ok: true,
      orders: [],
      page: 1,
      pageCount: 1,
      totalOrders: 0,
    });
  });

  test("builds a row per order with its receiving state", async () => {
    const po = order(1);
    const page = await loadPurchaseOrdersPage(
      sources([po], { [po.id]: [received(8, 2)] }),
      1,
    );
    assert.ok(page.ok);
    assert.deepEqual(page.orders, [
      {
        id: po.id,
        name: "#PO1",
        supplierName: "Acme Trading",
        date: "2026-01-02",
        status: "received",
        totals: { ordered: 10, accepted: 8, rejected: 2, inTransit: 0 },
        unexpectedItems: 0,
        lines: [
          {
            id: "line-1",
            title: "Mug · Blue",
            supplierSku: "AC-100",
            unitCost: "2.50 GBP",
            ordered: 10,
            accepted: 8,
            rejected: 2,
            inTransit: 0,
            notShipped: 0,
            overReceived: 0,
            status: "received",
            matchable: true,
          },
        ],
      },
    ]);
  });

  test("newest first; a draft is dated by creation and has no shipments fetched", async () => {
    const older = order(1);
    const newer = order(5);
    const draft = order(9, { status: "DRAFT", orderedAt: null });
    const fake = sources([older, draft, newer]);

    const page = await loadPurchaseOrdersPage(fake, 1);

    assert.ok(page.ok);
    assert.deepEqual(
      page.orders.map((row) => [row.name, row.status, row.date]),
      [
        ["#PO9", "draft", "2026-01-10"],
        ["#PO5", "not_received", "2026-01-06"],
        ["#PO1", "not_received", "2026-01-02"],
      ],
    );
    assert.deepEqual(fake.shipmentCalls, [newer.id, older.id]);
  });

  test("pages the list and only fetches shipments for the visible orders", async () => {
    const orders = Array.from({ length: ORDERS_PER_PAGE + 3 }, (_, i) =>
      order(i + 1, {
        orderedAt: `2026-02-01T00:00:${String(i).padStart(2, "0")}Z`,
      }),
    );
    const fake = sources(orders);

    const second = await loadPurchaseOrdersPage(fake, 2);

    assert.ok(second.ok);
    assert.equal(second.page, 2);
    assert.equal(second.pageCount, 2);
    assert.equal(second.totalOrders, ORDERS_PER_PAGE + 3);
    assert.deepEqual(
      second.orders.map((row) => row.name),
      ["#PO3", "#PO2", "#PO1"],
    );
    assert.equal(fake.shipmentCalls.length, 3);
    // Lines are read for the visible orders only, in one call.
    assert.deepEqual(fake.orderCalls, [
      [orders[2].id, orders[1].id, orders[0].id],
    ]);
    assert.deepEqual(
      fake.recorded.map((rows) => rows.map((row) => row.name)),
      [["#PO3", "#PO2", "#PO1"]],
    );

    // A page past the end shows the last page instead of an empty one.
    const beyond = await loadPurchaseOrdersPage(sources(orders), 99);
    assert.ok(beyond.ok);
    assert.equal(beyond.page, 2);
  });

  test("an order deleted after the list was read is left out", async () => {
    const kept = order(1);
    const deleted = order(2);
    const fake = {
      ...sources([kept, deleted]),
      getOrders: async () => [kept],
    };
    const page = await loadPurchaseOrdersPage(fake, 1);
    assert.ok(page.ok);
    assert.deepEqual(
      page.orders.map((row) => row.name),
      ["#PO1"],
    );
    assert.equal(page.totalOrders, 2);
    assert.deepEqual(fake.shipmentCalls, [kept.id]);
  });

  test("a unit cost is shown with the currency's decimals", async () => {
    const po = order(1);
    po.lines[0] = {
      ...po.lines[0],
      unitCost: { amount: "1.2", currencyCode: "AMD" },
    };
    const page = await loadPurchaseOrdersPage(sources([po]), 1);
    assert.ok(page.ok);
    assert.equal(page.orders[0].lines[0].unitCost, "1.20 AMD");
  });

  test("a line without a variant is titled by its product alone", async () => {
    const po = order(1);
    po.lines[0] = { ...po.lines[0], variantTitle: null };
    const page = await loadPurchaseOrdersPage(sources([po]), 1);
    assert.ok(page.ok);
    assert.equal(page.orders[0].lines[0].title, "Mug");
  });

  test("a line without a title or cost still renders", async () => {
    const po = order(1);
    po.lines[0] = {
      ...po.lines[0],
      title: null,
      variantTitle: null,
      unitCost: null,
      inventoryItemId: null,
    };
    const page = await loadPurchaseOrdersPage(sources([po]), 1);
    assert.ok(page.ok);
    const [line] = page.orders[0].lines;
    assert.equal(line.title, "Untitled item");
    assert.equal(line.unitCost, null);
    assert.equal(line.matchable, false);
  });

  test("Shopify failures become a problem the page can show", async () => {
    const cases: [Error, string][] = [
      [new ShopifyAccessError("Access denied"), "access"],
      [new ShopifyThrottledError(4), "throttled"],
      [new ShopifyLimitError("too many"), "limit"],
      [new ShopifyGraphqlError(["boom"], []), "shopify"],
    ];
    for (const [error, problem] of cases) {
      const failing = {
        listSummaries: async () => {
          throw error;
        },
        getOrders: async () => [],
        listShipments: async () => [],
      };
      assert.deepEqual(await loadPurchaseOrdersPage(failing, 1), {
        ok: false,
        problem,
      });
    }

    // A failure while reading shipments is reported the same way.
    const po = order(1);
    const failingShipments = {
      ...listedAs([po]),
      getOrders: async () => [po],
      listShipments: async () => {
        throw new ShopifyThrottledError(4);
      },
    };
    assert.deepEqual(await loadPurchaseOrdersPage(failingShipments, 1), {
      ok: false,
      problem: "throttled",
    });
  });

  test("a Shopify failure is reported with what was being read", async () => {
    const reports: [string, Error][] = [];
    const reportFailure = (what: string, error: Error) => {
      reports.push([what, error]);
    };
    const denied = new ShopifyAccessError("Access denied");
    await loadPurchaseOrdersPage(
      {
        listSummaries: async () => {
          throw denied;
        },
        getOrders: async () => [],
        listShipments: async () => [],
        reportFailure,
      },
      1,
    );
    const throttled = new ShopifyThrottledError(4);
    const po = order(1);
    await loadPurchaseOrdersPage(
      {
        ...listedAs([po]),
        getOrders: async () => [po],
        listShipments: async () => {
          throw throttled;
        },
        reportFailure,
      },
      1,
    );
    assert.deepEqual(reports, [
      ["purchase orders", denied],
      [`shipments of purchase order ${po.name}`, throttled],
    ]);

    // Nothing is reported when the reads succeed, or for an error that is rethrown.
    reports.length = 0;
    await loadPurchaseOrdersPage(
      {
        ...listedAs([po]),
        getOrders: async () => [po],
        listShipments: async () => [],
        reportFailure,
      },
      1,
    );
    await assert.rejects(
      loadPurchaseOrdersPage(
        {
          listSummaries: async () => {
            throw new TypeError("bug");
          },
          getOrders: async () => [],
          listShipments: async () => [],
          reportFailure,
        },
        1,
      ),
      TypeError,
    );
    assert.deepEqual(reports, []);
  });

  test("anything that is not a Shopify API error is rethrown", async () => {
    const redirect = new Response(null, { status: 401 });
    for (const thrown of [redirect, new TypeError("bug")]) {
      const failing = {
        listSummaries: async () => {
          throw thrown;
        },
        getOrders: async () => [],
        listShipments: async () => [],
      };
      await assert.rejects(
        loadPurchaseOrdersPage(failing, 1),
        (error: unknown) => error === thrown,
      );
    }
  });
});

describe("receivedSummary", () => {
  test("mentions rejected and in-transit units only when there are any", () => {
    assert.equal(
      receivedSummary({ ordered: 12, accepted: 0, rejected: 0, inTransit: 0 }),
      "0 of 12 units accepted",
    );
    assert.equal(
      receivedSummary({ ordered: 16, accepted: 13, rejected: 1, inTransit: 0 }),
      "13 of 16 units accepted, 1 rejected",
    );
    assert.equal(
      receivedSummary({ ordered: 16, accepted: 13, rejected: 1, inTransit: 2 }),
      "13 of 16 units accepted, 1 rejected, 2 in transit",
    );
    assert.equal(
      receivedSummary({ ordered: 6, accepted: 3, rejected: 0, inTransit: 3 }),
      "3 of 6 units accepted, 3 in transit",
    );
  });
});

describe("parsePage", () => {
  test("accepts positive whole numbers and falls back to 1", () => {
    assert.equal(parsePage("3"), 3);
    assert.equal(parsePage("1"), 1);
    for (const junk of [
      null,
      "",
      "0",
      "-2",
      "1.5",
      "abc",
      "2; DROP",
      "9999999",
    ]) {
      assert.equal(parsePage(junk), 1, String(junk));
    }
  });
});
