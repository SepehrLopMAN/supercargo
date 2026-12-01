// Run: node --test app/lib/shopify/shopify.test.ts
// Every response here is synthetic: hand-written to match the API's shape, never recorded
// from a store.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  ShopifyAccessError,
  ShopifyGraphqlError,
  ShopifyLimitError,
  ShopifyResponseError,
  ShopifyThrottledError,
  chunk,
  fetchAll,
  retryDelayMs,
  runQuery,
  toMoney,
} from "./client.ts";
import type { AdminGraphql } from "./client.ts";
import { getInventoryItemNames, getInventoryItems, updateUnitCost } from "./inventory.ts";
import {
  listPurchaseOrderSupplierNames,
  getPurchaseOrders,
  listPurchaseOrderSummaries,
  listPurchaseOrders,
} from "./purchase-orders.ts";
import {
  listShipmentsForPurchaseOrder,
  receivedByInventoryItem,
} from "./shipments.ts";
import type { Shipment } from "./shipments.ts";
import { getShopCurrency, getShopName } from "./shop.ts";
import { listVariantsByVendor, vendorSearchTerm } from "./variants.ts";
import { listProductVendors } from "./vendors.ts";

interface Call {
  operation: string;
  variables: Record<string, unknown>;
}

type Reply = unknown | ((call: Call) => unknown);

/**
 * A fake `admin.graphql`. Replies are queued per operation name and consumed in order; a
 * reply that is an Error is thrown, anything else is returned as the JSON body.
 */
function fakeGraphql(replies: Record<string, Reply[]>) {
  const calls: Call[] = [];
  const queues = new Map(
    Object.entries(replies).map(([name, list]) => [name, [...list]]),
  );
  const graphql: AdminGraphql = async (query, options) => {
    const operation = /(?:query|mutation) (\w+)/.exec(query)?.[1] ?? "";
    const call = { operation, variables: options?.variables ?? {} };
    calls.push(call);
    const next = queues.get(operation)?.shift();
    if (next === undefined) throw new Error(`Unexpected query ${operation}`);
    const body = typeof next === "function" ? next(call) : next;
    if (body instanceof Error || body instanceof Response) throw body;
    return Response.json(body);
  };
  return { graphql, calls };
}

const noSleep = { sleep: async () => {} };
const page = (hasNextPage: boolean, endCursor: string | null = null) => ({
  hasNextPage,
  endCursor,
});
const throttled = {
  errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
  extensions: {
    cost: {
      requestedQueryCost: 800,
      throttleStatus: { currentlyAvailable: 300, restoreRate: 100 },
    },
  },
};
const QUERY = "query Example { shop { name } }";

describe("runQuery", () => {
  test("returns data", async () => {
    const { graphql } = fakeGraphql({
      Example: [{ data: { shop: { name: "Test" } } }],
    });
    assert.deepEqual(await runQuery(graphql, QUERY), {
      shop: { name: "Test" },
    });
  });

  test("retries a throttled query after the bucket refills, then succeeds", async () => {
    const waits: number[] = [];
    const { graphql, calls } = fakeGraphql({
      Example: [throttled, throttled, { data: { ok: true } }],
    });
    const data = await runQuery(
      graphql,
      QUERY,
      {},
      {
        sleep: async (ms) => {
          waits.push(ms);
        },
      },
    );
    assert.deepEqual(data, { ok: true });
    assert.equal(calls.length, 3);
    assert.deepEqual(waits, [5_000, 5_000]); // (800 − 300) / 100 per second
  });

  test("gives up with a typed error when throttling does not stop", async () => {
    const { graphql, calls } = fakeGraphql({
      Example: [throttled, throttled, throttled],
    });
    await assert.rejects(
      runQuery(graphql, QUERY, {}, { ...noSleep, maxAttempts: 3 }),
      (error: unknown) =>
        error instanceof ShopifyThrottledError && error.attempts === 3,
    );
    assert.equal(calls.length, 3);
  });

  test("a missing scope becomes ShopifyAccessError", async () => {
    const { graphql } = fakeGraphql({
      Example: [
        {
          errors: [
            {
              message: "Access denied for inventoryPurchaseOrders field.",
              extensions: { code: "ACCESS_DENIED" },
            },
          ],
        },
      ],
    });
    await assert.rejects(runQuery(graphql, QUERY), ShopifyAccessError);
  });

  test("other GraphQL errors become ShopifyGraphqlError with their codes", async () => {
    const { graphql } = fakeGraphql({
      Example: [
        {
          errors: [
            {
              message: "Field 'x' doesn't exist",
              extensions: { code: "undefinedField" },
            },
            { message: "Something else" },
          ],
        },
      ],
    });
    await assert.rejects(runQuery(graphql, QUERY), (error: unknown) => {
      assert.ok(error instanceof ShopifyGraphqlError);
      assert.equal(error.message, "Field 'x' doesn't exist; Something else");
      assert.deepEqual(error.codes, ["undefinedField"]);
      return true;
    });
  });

  test("reads errors from the body of an error thrown by the client", async () => {
    const thrown = Object.assign(new Error("GraphQL operation failed"), {
      body: {
        errors: {
          graphQLErrors: [
            { message: "Throttled", extensions: { code: "THROTTLED" } },
          ],
        },
      },
    });
    const { graphql, calls } = fakeGraphql({
      Example: [thrown, { data: { ok: true } }],
    });
    assert.deepEqual(await runQuery(graphql, QUERY, {}, noSleep), { ok: true });
    assert.equal(calls.length, 2);
  });

  test("a network failure or an empty response becomes ShopifyResponseError", async () => {
    const network = fakeGraphql({ Example: [new Error("socket hang up")] });
    await assert.rejects(runQuery(network.graphql, QUERY), (error: unknown) => {
      assert.ok(error instanceof ShopifyResponseError);
      assert.equal((error.cause as Error).message, "socket hang up");
      return true;
    });

    const empty = fakeGraphql({ Example: [{ data: null }] });
    await assert.rejects(runQuery(empty.graphql, QUERY), ShopifyResponseError);
  });

  test("a Response thrown to restart authentication passes through untouched", async () => {
    const redirect = new Response(null, { status: 401 });
    const { graphql } = fakeGraphql({ Example: [redirect] });
    await assert.rejects(
      runQuery(graphql, QUERY),
      (error: unknown) => error === redirect,
    );
  });
});

describe("retryDelayMs", () => {
  test("stays within one to ten seconds and has a default", () => {
    const body = (
      requested: number,
      available: number,
      restoreRate: number,
    ) => ({
      extensions: {
        cost: {
          requestedQueryCost: requested,
          throttleStatus: { currentlyAvailable: available, restoreRate },
        },
      },
    });
    assert.equal(retryDelayMs(body(100, 90, 100)), 1_000);
    assert.equal(retryDelayMs(body(1_000, 0, 50)), 10_000);
    assert.equal(retryDelayMs(body(500, 0, 100)), 5_000);
    assert.equal(retryDelayMs(body(500, 0, 0)), 2_000);
    assert.equal(retryDelayMs({}), 2_000);
  });
});

describe("fetchAll", () => {
  test("follows cursors to the end", async () => {
    const cursors: (string | null)[] = [];
    const nodes = await fetchAll("Things", async (after) => {
      cursors.push(after);
      if (after === null) return { nodes: [1, 2], pageInfo: page(true, "c1") };
      if (after === "c1") return { nodes: [3], pageInfo: page(true, "c2") };
      return { nodes: [4], pageInfo: page(false) };
    });
    assert.deepEqual(nodes, [1, 2, 3, 4]);
    assert.deepEqual(cursors, [null, "c1", "c2"]);
  });

  test("fails loudly instead of truncating or looping", async () => {
    await assert.rejects(
      fetchAll(
        "Things",
        async () => ({ nodes: [1], pageInfo: page(true, "same") }),
        { maxPages: 3 },
      ),
      ShopifyLimitError,
    );
    await assert.rejects(
      fetchAll("Things", async () => ({ nodes: [1], pageInfo: page(true) })),
      ShopifyResponseError,
    );
    await assert.rejects(
      fetchAll("Things", async () => null),
      ShopifyResponseError,
    );
  });
});

describe("toMoney and chunk", () => {
  test("money stays a decimal string and malformed values are rejected", () => {
    assert.deepEqual(toMoney({ amount: "4.10", currencyCode: "GBP" }, "x"), {
      amount: "4.10",
      currencyCode: "GBP",
    });
    assert.equal(toMoney(null, "x"), null);
    for (const bad of [
      { amount: "4,10", currencyCode: "GBP" },
      { amount: "abc", currencyCode: "GBP" },
      { amount: "1.0" },
      "4.10",
    ]) {
      assert.throws(() => toMoney(bad, "x"), ShopifyResponseError);
    }
  });

  test("chunk splits a list into batches", () => {
    assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
    assert.deepEqual(chunk([], 2), []);
  });
});

const poLine = (n: number) => ({
  id: `gid://shopify/InventoryPurchaseOrderLineItem/${n}`,
  title: `Item ${n}`,
  variantTitle: null,
  supplierSku: `SUP-${n}`,
  totalQuantity: 10 * n,
  unitCost: { amount: "2.50", currencyCode: "GBP" },
  inventoryItem: { id: `gid://shopify/InventoryItem/${n}`, sku: ` ITEM-${n} ` },
});
const poNode = (n: number, lines: unknown[], linesPage = page(false)) => ({
  id: `gid://shopify/InventoryPurchaseOrder/${n}`,
  name: `#PO${n}`,
  status: n % 2 === 0 ? "DRAFT" : "ORDERED",
  currency: "GBP",
  dateCreated: "2026-01-05T10:00:00Z",
  orderedAt: n % 2 === 0 ? null : "2026-01-06T09:00:00Z",
  origin: n === 3 ? null : { supplierName: "Acme Trading" },
  lineItems: { nodes: lines, pageInfo: linesPage },
});

describe("listPurchaseOrders", () => {
  test("reads every page of orders and every page of a long order's lines", async () => {
    const { graphql, calls } = fakeGraphql({
      PurchaseOrders: [
        {
          data: {
            inventoryPurchaseOrders: {
              nodes: [
                poNode(1, [poLine(1), poLine(2)], page(true, "line-cursor")),
                poNode(2, []),
              ],
              pageInfo: page(true, "order-cursor"),
            },
          },
        },
        {
          data: {
            inventoryPurchaseOrders: {
              nodes: [
                poNode(3, [
                  { ...poLine(9), unitCost: null, inventoryItem: null },
                ]),
              ],
              pageInfo: page(false),
            },
          },
        },
      ],
      PurchaseOrderLines: [
        {
          data: {
            inventoryPurchaseOrder: {
              lineItems: {
                nodes: [
                  poLine(3),
                  {
                    ...poLine(4),
                    inventoryItem: {
                      id: "gid://shopify/InventoryItem/4",
                      sku: " ",
                    },
                  },
                ],
                pageInfo: page(false),
              },
            },
          },
        },
      ],
    });

    const orders = await listPurchaseOrders(graphql);

    assert.deepEqual(
      orders.map((order) => [order.name, order.status, order.lines.length]),
      [
        ["#PO1", "ORDERED", 4],
        ["#PO2", "DRAFT", 0],
        ["#PO3", "ORDERED", 1],
      ],
    );
    assert.deepEqual(orders[0].lines[2], {
      id: "gid://shopify/InventoryPurchaseOrderLineItem/3",
      title: "Item 3",
      variantTitle: null,
      supplierSku: "SUP-3",
      inventoryItemId: "gid://shopify/InventoryItem/3",
      sku: "ITEM-3",
      quantity: 30,
      unitCost: { amount: "2.50", currencyCode: "GBP" },
    });
    assert.equal(orders[0].supplierName, "Acme Trading");
    assert.equal(orders[1].orderedAt, null);
    assert.equal(orders[2].supplierName, null);
    assert.equal(orders[2].lines[0].unitCost, null);
    assert.equal(orders[2].lines[0].inventoryItemId, null);
    assert.equal(orders[2].lines[0].sku, null);
    // A blank SKU is no SKU.
    assert.equal(orders[0].lines[3].sku, null);

    assert.deepEqual(
      calls.map((call) => [call.operation, call.variables.after ?? null]),
      [
        ["PurchaseOrders", null],
        ["PurchaseOrders", "order-cursor"],
        ["PurchaseOrderLines", "line-cursor"],
      ],
    );
    assert.equal(
      calls[2].variables.id,
      "gid://shopify/InventoryPurchaseOrder/1",
    );
  });

  test("drops the placeholder variant title of a product without options", async () => {
    const { graphql } = fakeGraphql({
      PurchaseOrders: [
        {
          data: {
            inventoryPurchaseOrders: {
              nodes: [
                poNode(1, [
                  { ...poLine(1), variantTitle: "Default Title" },
                  { ...poLine(2), variantTitle: "Blue / Large" },
                  { ...poLine(3), variantTitle: null },
                  { ...poLine(4), variantTitle: "  " },
                  { ...poLine(5), variantTitle: " Red " },
                ]),
              ],
              pageInfo: page(false),
            },
          },
        },
      ],
    });
    const [order] = await listPurchaseOrders(graphql, noSleep);
    assert.deepEqual(
      order.lines.map((line) => line.variantTitle),
      [null, "Blue / Large", null, null, "Red"],
    );
  });
});

/** An order node as the summaries query returns it: without its lines. */
const summaryNode = (n: number) => {
  const node: Record<string, unknown> = { ...poNode(n, []) };
  delete node.lineItems;
  return node;
};

describe("getPurchaseOrders", () => {
  test("reads the given orders by ID, 20 per query, completing long ones and skipping deleted ones", async () => {
    const ids = Array.from(
      { length: 22 },
      (_, i) => `gid://shopify/InventoryPurchaseOrder/${i + 1}`,
    );
    const { graphql, calls } = fakeGraphql({
      PurchaseOrdersById: [
        {
          data: {
            nodes: [
              poNode(1, [poLine(1)], page(true, "line-cursor")),
              null,
              // An ID of another type comes back without the order's fields.
              {},
              ...Array.from({ length: 17 }, (_, i) => poNode(i + 4, [])),
            ],
          },
        },
        { data: { nodes: [poNode(21, []), poNode(22, [poLine(5)])] } },
      ],
      PurchaseOrderLines: [
        {
          data: {
            inventoryPurchaseOrder: {
              lineItems: { nodes: [poLine(2)], pageInfo: page(false) },
            },
          },
        },
      ],
    });

    const orders = await getPurchaseOrders(graphql, ids, noSleep);

    assert.equal(orders.length, 20);
    assert.deepEqual(
      orders[0].lines.map((line) => line.title),
      ["Item 1", "Item 2"],
    );
    assert.equal(orders[19].name, "#PO22");
    assert.deepEqual(
      calls.map((call) => call.operation),
      ["PurchaseOrdersById", "PurchaseOrderLines", "PurchaseOrdersById"],
    );
    assert.equal((calls[0].variables.ids as string[]).length, 20);
    assert.deepEqual(calls[2].variables.ids, ids.slice(20));
  });

  test("no IDs, no query", async () => {
    const { graphql, calls } = fakeGraphql({});
    assert.deepEqual(await getPurchaseOrders(graphql, []), []);
    assert.equal(calls.length, 0);
  });
});

describe("listPurchaseOrderSummaries", () => {
  test("reads every order without lines, 250 per query", async () => {
    const first = summaryNode(1);
    const second = summaryNode(2);
    const { graphql, calls } = fakeGraphql({
      PurchaseOrderSummaries: [
        {
          data: {
            inventoryPurchaseOrders: {
              nodes: [first],
              pageInfo: page(true, "c1"),
            },
          },
        },
        {
          data: {
            inventoryPurchaseOrders: {
              nodes: [{ ...second, origin: null }],
              pageInfo: page(false),
            },
          },
        },
      ],
    });
    const orders = await listPurchaseOrderSummaries(graphql);
    assert.deepEqual(
      orders.map((order) => [order.name, order.status, order.supplierName]),
      [
        ["#PO1", "ORDERED", "Acme Trading"],
        ["#PO2", "DRAFT", null],
      ],
    );
    assert.equal("lines" in orders[0], false);
    assert.deepEqual(
      calls.map((call) => [call.variables.first, call.variables.after ?? null]),
      [
        [250, null],
        [250, "c1"],
      ],
    );
  });

  test("stops with a limit error past 5,000 orders", async () => {
    const node = summaryNode(1);
    const reply = {
      data: {
        inventoryPurchaseOrders: { nodes: [node], pageInfo: page(true, "c") },
      },
    };
    const { graphql } = fakeGraphql({
      PurchaseOrderSummaries: Array.from({ length: 21 }, () => reply),
    });
    await assert.rejects(
      listPurchaseOrderSummaries(graphql),
      ShopifyLimitError,
    );
  });
});

const shipmentNode = (n: number, status: string) => ({
  id: `gid://shopify/InventoryShipment/${n}`,
  name: `#S${n}`,
  status,
});
const shipmentLine = (
  item: number | null,
  quantity: number,
  accepted: number,
  rejected: number,
) => ({
  id: `gid://shopify/InventoryShipmentLineItem/${item}-${quantity}`,
  quantity,
  acceptedQuantity: accepted,
  rejectedQuantity: rejected,
  unreceivedQuantity: quantity - accepted - rejected,
  inventoryItem:
    item === null ? null : { id: `gid://shopify/InventoryItem/${item}` },
});
const linesReply = (lines: unknown[], pageInfo = page(false)) => ({
  data: { inventoryShipment: { lineItems: { nodes: lines, pageInfo } } },
});

describe("listShipmentsForPurchaseOrder", () => {
  test("walks transfers, shipments and lines, paging at every level", async () => {
    const { graphql, calls } = fakeGraphql({
      PurchaseOrderTransfers: [
        {
          data: {
            inventoryPurchaseOrder: {
              transfers: {
                nodes: [
                  {
                    id: "gid://shopify/InventoryTransfer/1",
                    name: "#T1",
                    status: "IN_PROGRESS",
                    shipments: {
                      nodes: [shipmentNode(1, "RECEIVED")],
                      pageInfo: page(true, "shipment-cursor"),
                    },
                  },
                ],
                pageInfo: page(false),
              },
            },
          },
        },
      ],
      TransferShipments: [
        {
          data: {
            inventoryTransfer: {
              shipments: {
                nodes: [shipmentNode(2, "IN_TRANSIT")],
                pageInfo: page(false),
              },
            },
          },
        },
      ],
      ShipmentLines: [
        linesReply([shipmentLine(1, 10, 8, 2)], page(true, "line-cursor")),
        linesReply([shipmentLine(2, 5, 5, 0)]),
        linesReply([shipmentLine(1, 4, 0, 0)]),
      ],
    });

    const shipments = await listShipmentsForPurchaseOrder(
      graphql,
      "gid://shopify/InventoryPurchaseOrder/1",
    );

    assert.deepEqual(
      shipments.map((s) => [s.name, s.status, s.transferId, s.lines.length]),
      [
        ["#S1", "RECEIVED", "gid://shopify/InventoryTransfer/1", 2],
        ["#S2", "IN_TRANSIT", "gid://shopify/InventoryTransfer/1", 1],
      ],
    );
    assert.deepEqual(shipments[0].lines[0], {
      id: "gid://shopify/InventoryShipmentLineItem/1-10",
      inventoryItemId: "gid://shopify/InventoryItem/1",
      quantity: 10,
      accepted: 8,
      rejected: 2,
      unreceived: 0,
    });
    assert.deepEqual(
      calls.map((call) => [call.operation, call.variables.after ?? null]),
      [
        ["PurchaseOrderTransfers", null],
        ["TransferShipments", "shipment-cursor"],
        ["ShipmentLines", null],
        ["ShipmentLines", "line-cursor"],
        ["ShipmentLines", null],
      ],
    );
  });

  test("a shipment with no line connection has no lines; a missing cursor is an error", async () => {
    const transfers = (shipmentsPage: unknown) => ({
      data: {
        inventoryPurchaseOrder: {
          transfers: {
            nodes: [
              {
                id: "gid://shopify/InventoryTransfer/1",
                name: "#T1",
                status: "IN_PROGRESS",
                shipments: {
                  nodes: [shipmentNode(1, "DRAFT")],
                  pageInfo: shipmentsPage,
                },
              },
            ],
            pageInfo: page(false),
          },
        },
      },
    });
    const id = "gid://shopify/InventoryPurchaseOrder/1";

    const empty = fakeGraphql({
      PurchaseOrderTransfers: [transfers(page(false))],
      ShipmentLines: [{ data: { inventoryShipment: { lineItems: null } } }],
    });
    const shipments = await listShipmentsForPurchaseOrder(empty.graphql, id);
    assert.deepEqual(shipments[0].lines, []);

    const noCursor = fakeGraphql({
      PurchaseOrderTransfers: [transfers(page(true, null))],
    });
    await assert.rejects(
      listShipmentsForPurchaseOrder(noCursor.graphql, id),
      ShopifyResponseError,
    );
    assert.equal(noCursor.calls.length, 1);
  });

  test("an unknown purchase order is an error, not an empty list", async () => {
    const { graphql } = fakeGraphql({
      PurchaseOrderTransfers: [{ data: { inventoryPurchaseOrder: null } }],
    });
    await assert.rejects(
      listShipmentsForPurchaseOrder(
        graphql,
        "gid://shopify/InventoryPurchaseOrder/404",
      ),
      ShopifyResponseError,
    );
  });
});

describe("receivedByInventoryItem", () => {
  const shipment = (
    status: Shipment["status"],
    lines: [number | null, number, number, number][],
  ): Shipment => ({
    id: "gid://shopify/InventoryShipment/1",
    name: "#S1",
    status,
    transferId: "gid://shopify/InventoryTransfer/1",
    lines: lines.map(([item, quantity, accepted, rejected]) => ({
      id: `line-${item}`,
      inventoryItemId: item === null ? null : `item-${item}`,
      quantity,
      accepted,
      rejected,
      unreceived: quantity - accepted - rejected,
    })),
  });

  test("sums per item across shipments; drafts and deleted products don't count", () => {
    const totals = receivedByInventoryItem([
      shipment("RECEIVED", [
        [1, 10, 8, 2],
        [2, 5, 5, 0],
      ]),
      shipment("PARTIALLY_RECEIVED", [[1, 6, 2, 0]]),
      shipment("IN_TRANSIT", [[2, 3, 0, 0]]),
      shipment("DRAFT", [[1, 100, 0, 0]]),
      shipment("RECEIVED", [[null, 7, 7, 0]]),
    ]);

    assert.deepEqual(Object.fromEntries(totals), {
      "item-1": { shipped: 16, accepted: 10, rejected: 2, unreceived: 4 },
      "item-2": { shipped: 8, accepted: 5, rejected: 0, unreceived: 3 },
    });
  });

  test("no shipments means no totals", () => {
    assert.equal(receivedByInventoryItem([]).size, 0);
  });
});

const itemNode = (n: number, levelsHaveMore = false) => ({
  __typename: "InventoryItem",
  id: `gid://shopify/InventoryItem/${n}`,
  sku: n === 2 ? null : `SKU-${n}`,
  tracked: true,
  unitCost: n === 2 ? null : { amount: "4.10", currencyCode: "GBP" },
  variant: {
    id: `gid://shopify/ProductVariant/${n}`,
    displayName: `Mug ${n} - Blue`,
    product: { id: `gid://shopify/Product/${n}`, vendor: "Acme Trading" },
  },
  inventoryLevels: {
    nodes: [
      {
        location: { id: "gid://shopify/Location/1", name: "Warehouse" },
        quantities: [
          { name: "available", quantity: 20 },
          { name: "on_hand", quantity: 23 },
          { name: "incoming", quantity: 12 },
        ],
      },
      {
        location: { id: "gid://shopify/Location/2", name: "Shop" },
        quantities: [{ name: "available", quantity: 4 }],
      },
    ],
    pageInfo: { hasNextPage: levelsHaveMore },
  },
});
const gid = (n: number) => `gid://shopify/InventoryItem/${n}`;

describe("getInventoryItems", () => {
  test("loads items in batches, once per ID, and skips IDs that no longer exist", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => gid(index + 1));
    const { graphql, calls } = fakeGraphql({
      InventoryItems: [
        (call: Call) => ({
          data: {
            nodes: (call.variables.ids as string[]).map((id, index) =>
              index === 0 ? itemNode(Number(id.split("/").pop())) : null,
            ),
          },
        }),
        { data: { nodes: [itemNode(11), itemNode(2)] } },
      ],
    });

    const items = await getInventoryItems(graphql, [...ids, gid(1), gid(12)]);

    assert.deepEqual(
      calls.map((call) => (call.variables.ids as string[]).length),
      [10, 2],
    );
    assert.deepEqual([...items.keys()], [gid(1), gid(11), gid(2)]);
    assert.deepEqual(items.get(gid(1)), {
      id: gid(1),
      sku: "SKU-1",
      tracked: true,
      unitCost: { amount: "4.10", currencyCode: "GBP" },
      variantId: "gid://shopify/ProductVariant/1",
      displayName: "Mug 1 - Blue",
      productId: "gid://shopify/Product/1",
      vendor: "Acme Trading",
      levels: [
        {
          locationId: "gid://shopify/Location/1",
          locationName: "Warehouse",
          available: 20,
          onHand: 23,
          incoming: 12,
        },
        {
          locationId: "gid://shopify/Location/2",
          locationName: "Shop",
          available: 4,
          onHand: 0,
          incoming: 0,
        },
      ],
    });
    assert.equal(items.get(gid(2))?.sku, null);
    assert.equal(items.get(gid(2))?.unitCost, null);
  });

  test("makes no request for an empty list and rejects IDs of another type", async () => {
    const { graphql, calls } = fakeGraphql({});
    assert.equal((await getInventoryItems(graphql, [])).size, 0);
    await assert.rejects(
      getInventoryItems(graphql, ["gid://shopify/Product/1"]),
      ShopifyResponseError,
    );
    assert.equal(calls.length, 0);
  });

  test("an item stocked at more locations than one query reads is an error", async () => {
    const { graphql } = fakeGraphql({
      InventoryItems: [{ data: { nodes: [itemNode(1, true)] } }],
    });
    await assert.rejects(
      getInventoryItems(graphql, [gid(1)]),
      ShopifyLimitError,
    );
  });
});

describe("listProductVendors", () => {
  test("reads every page and leaves out blank vendors", async () => {
    const { graphql, calls } = fakeGraphql({
      ProductVendors: [
        {
          data: {
            productVendors: {
              nodes: ["Acme Trading", "", "Borealis Paper"],
              pageInfo: page(true, "cursor-1"),
            },
          },
        },
        {
          data: {
            productVendors: {
              nodes: ["   ", "Cedar & Co"],
              pageInfo: page(false),
            },
          },
        },
      ],
    });
    assert.deepEqual(await listProductVendors(graphql, noSleep), [
      "Acme Trading",
      "Borealis Paper",
      "Cedar & Co",
    ]);
    assert.deepEqual(
      calls.map((call) => call.variables.after),
      [null, "cursor-1"],
    );
  });

  test("a store without vendors gives an empty list", async () => {
    const { graphql } = fakeGraphql({
      ProductVendors: [
        { data: { productVendors: null } },
        {
          data: {
            productVendors: { nodes: [], pageInfo: page(false) },
          },
        },
      ],
    });
    assert.deepEqual(await listProductVendors(graphql, noSleep), []);
    assert.deepEqual(await listProductVendors(graphql, noSleep), []);
  });

  test("a missing permission surfaces as an access error", async () => {
    const { graphql } = fakeGraphql({
      ProductVendors: [
        {
          errors: [
            {
              message: "Access denied for productVendors field.",
              extensions: { code: "ACCESS_DENIED" },
            },
          ],
        },
      ],
    });
    await assert.rejects(
      listProductVendors(graphql, noSleep),
      ShopifyAccessError,
    );
  });
});

describe("getShopName", () => {
  const nameFrom = (data: unknown) =>
    getShopName(fakeGraphql({ ShopName: [{ data }] }).graphql, noSleep);

  test("returns the store's name, trimmed", async () => {
    assert.equal(
      await nameFrom({ shop: { name: "Maple Street Goods" } }),
      "Maple Street Goods",
    );
    assert.equal(
      await nameFrom({ shop: { name: "  Maple Street Goods " } }),
      "Maple Street Goods",
    );
  });

  test("a blank or missing name is null, not an error", async () => {
    assert.equal(await nameFrom({ shop: { name: "   " } }), null);
    assert.equal(await nameFrom({ shop: { name: null } }), null);
    assert.equal(await nameFrom({ shop: null }), null);
    assert.equal(await nameFrom({}), null);
  });

  test("an API failure surfaces as a Shopify error", async () => {
    const { graphql } = fakeGraphql({
      ShopName: [
        {
          errors: [
            {
              message: "Access denied for shop field.",
              extensions: { code: "ACCESS_DENIED" },
            },
          ],
        },
      ],
    });
    await assert.rejects(getShopName(graphql, noSleep), ShopifyAccessError);
  });
});

describe("listPurchaseOrderSupplierNames", () => {
  test("returns one name per order that has a supplier", async () => {
    const names = (
      list: (string | null)[],
      next: boolean,
      cursor?: string,
    ) => ({
      data: {
        inventoryPurchaseOrders: {
          nodes: list.map((supplierName) =>
            supplierName === null
              ? { origin: null }
              : { origin: { supplierName } },
          ),
          pageInfo: page(next, cursor ?? null),
        },
      },
    });
    const { graphql, calls } = fakeGraphql({
      PurchaseOrderSuppliers: [
        names(["Acme Trading", null, "  "], true, "cursor-1"),
        names([" Acme Trading ", "Borealis Paper"], false),
      ],
    });
    assert.deepEqual(await listPurchaseOrderSupplierNames(graphql, noSleep), [
      "Acme Trading",
      "Acme Trading",
      "Borealis Paper",
    ]);
    assert.deepEqual(
      calls.map((call) => call.variables),
      [
        { first: 250, after: null },
        { first: 250, after: "cursor-1" },
      ],
    );
  });

  test("ignores a supplier name that is not text", async () => {
    const { graphql } = fakeGraphql({
      PurchaseOrderSuppliers: [
        {
          data: {
            inventoryPurchaseOrders: {
              nodes: [
                { origin: { supplierName: 42 } },
                { origin: { supplierName: "Acme" } },
              ],
              pageInfo: page(false),
            },
          },
        },
      ],
    });
    assert.deepEqual(await listPurchaseOrderSupplierNames(graphql, noSleep), [
      "Acme",
    ]);
  });

  test("stops with a limit error rather than read an unbounded number of orders", async () => {
    const { graphql, calls } = fakeGraphql({
      PurchaseOrderSuppliers: Array.from({ length: 25 }, (_, i) => ({
        data: {
          inventoryPurchaseOrders: {
            nodes: [{ origin: { supplierName: "Acme" } }],
            pageInfo: page(true, `cursor-${i}`),
          },
        },
      })),
    });
    await assert.rejects(
      listPurchaseOrderSupplierNames(graphql, noSleep),
      ShopifyLimitError,
    );
    assert.equal(calls.length, 20);
  });
});

describe("listVariantsByVendor", () => {
  const variant = (
    n: number,
    vendor: string,
    title = "Default Title",
    sku: string | null = `SKU-${n}`,
  ) => ({
    title,
    product: { title: `Product ${n}`, vendor },
    inventoryItem: { id: `gid://shopify/InventoryItem/${n}`, sku },
  });

  test("searches for the vendor names and maps every page", async () => {
    const { graphql, calls } = fakeGraphql({
      VariantsByVendor: [
        {
          data: {
            productVariants: {
              nodes: [
                variant(1, "Acme Trading"),
                variant(2, "Acme Trading", "Blue / Large", "  "),
              ],
              pageInfo: page(true, "cursor-1"),
            },
          },
        },
        {
          data: {
            productVariants: {
              // The same item twice is kept once.
              nodes: [
                variant(2, "Acme Trading"),
                variant(3, "ACME Trading Ltd", " ", null),
              ],
              pageInfo: page(false),
            },
          },
        },
      ],
    });
    const items = await listVariantsByVendor(
      graphql,
      ["Acme Trading", " ACME Trading Ltd ", "Acme Trading", "  "],
      noSleep,
    );
    assert.deepEqual(items, [
      {
        inventoryItemId: "gid://shopify/InventoryItem/1",
        productTitle: "Product 1",
        variantTitle: null,
        sku: "SKU-1",
        vendor: "Acme Trading",
      },
      {
        inventoryItemId: "gid://shopify/InventoryItem/2",
        productTitle: "Product 2",
        variantTitle: "Blue / Large",
        sku: null,
        vendor: "Acme Trading",
      },
      {
        inventoryItemId: "gid://shopify/InventoryItem/3",
        productTitle: "Product 3",
        variantTitle: null,
        sku: null,
        vendor: "ACME Trading Ltd",
      },
    ]);
    assert.deepEqual(
      calls.map((call) => [call.variables.query, call.variables.after]),
      [
        ['vendor:"Acme Trading" OR vendor:"ACME Trading Ltd"', null],
        ['vendor:"Acme Trading" OR vendor:"ACME Trading Ltd"', "cursor-1"],
      ],
    );
  });

  test("no vendor names means no request", async () => {
    const { graphql, calls } = fakeGraphql({});
    assert.deepEqual(await listVariantsByVendor(graphql, [], noSleep), []);
    assert.deepEqual(await listVariantsByVendor(graphql, [" "], noSleep), []);
    assert.equal(calls.length, 0);
  });

  test("many names are searched in groups", async () => {
    const empty = {
      data: { productVariants: { nodes: [], pageInfo: page(false) } },
    };
    const { graphql, calls } = fakeGraphql({
      VariantsByVendor: [empty, empty, empty],
    });
    const names = Array.from({ length: 21 }, (_, index) => `Vendor ${index}`);
    await listVariantsByVendor(graphql, names, noSleep);
    assert.equal(calls.length, 3);
    assert.equal(String(calls[2].variables.query), 'vendor:"Vendor 20"');
  });

  test("stops with a limit error rather than read without end", async () => {
    const { graphql } = fakeGraphql({
      VariantsByVendor: Array.from({ length: 21 }, (_, index) => ({
        data: {
          productVariants: {
            nodes: [variant(index + 1, "Acme Trading")],
            pageInfo: page(true, `cursor-${index}`),
          },
        },
      })),
    });
    await assert.rejects(
      listVariantsByVendor(graphql, ["Acme Trading"], noSleep),
      ShopifyLimitError,
    );
  });

  test("vendorSearchTerm quotes the name and escapes quotes and backslashes", () => {
    assert.equal(vendorSearchTerm("Acme"), 'vendor:"Acme"');
    assert.equal(
      vendorSearchTerm("Harbor & Vine: Co (UK)"),
      'vendor:"Harbor & Vine: Co (UK)"',
    );
    assert.equal(
      vendorSearchTerm('The "Best" Co'),
      'vendor:"The \\"Best\\" Co"',
    );
    assert.equal(vendorSearchTerm("Back\\slash"), 'vendor:"Back\\\\slash"');
  });
});

describe("getInventoryItemNames", () => {
  const nameNode = (n: number, title = "Default Title") => ({
    __typename: "InventoryItem",
    id: `gid://shopify/InventoryItem/${n}`,
    sku: `SKU-${n}`,
    variant: {
      title,
      product: { title: `Product ${n}`, vendor: "Acme Trading" },
    },
  });

  test("returns names by ID and leaves out what no longer exists", async () => {
    const { graphql, calls } = fakeGraphql({
      InventoryItemNames: [
        {
          data: {
            nodes: [
              nameNode(1),
              null,
              nameNode(3, "Red"),
              { __typename: "Product" },
            ],
          },
        },
      ],
    });
    const names = await getInventoryItemNames(
      graphql,
      [
        "gid://shopify/InventoryItem/1",
        "gid://shopify/InventoryItem/2",
        "gid://shopify/InventoryItem/3",
        "gid://shopify/InventoryItem/1",
      ],
      noSleep,
    );
    assert.deepEqual(
      [...names.keys()],
      ["gid://shopify/InventoryItem/1", "gid://shopify/InventoryItem/3"],
    );
    assert.deepEqual(names.get("gid://shopify/InventoryItem/3"), {
      inventoryItemId: "gid://shopify/InventoryItem/3",
      productTitle: "Product 3",
      variantTitle: "Red",
      sku: "SKU-3",
      vendor: "Acme Trading",
    });
    assert.equal(
      names.get("gid://shopify/InventoryItem/1")?.variantTitle,
      null,
    );
    // Duplicates are asked for once.
    assert.equal((calls[0].variables.ids as string[]).length, 3);
  });

  test("asks in batches and rejects an ID of another type", async () => {
    const { graphql, calls } = fakeGraphql({
      InventoryItemNames: [{ data: { nodes: [] } }, { data: { nodes: [] } }],
    });
    const ids = Array.from(
      { length: 51 },
      (_, index) => `gid://shopify/InventoryItem/${index + 1}`,
    );
    assert.equal((await getInventoryItemNames(graphql, ids, noSleep)).size, 0);
    assert.equal(calls.length, 2);
    assert.equal((await getInventoryItemNames(graphql, [], noSleep)).size, 0);

    await assert.rejects(
      getInventoryItemNames(graphql, ["gid://shopify/Product/1"], noSleep),
      ShopifyResponseError,
    );
  });
});

describe("updateUnitCost", () => {
  const ITEM = "gid://shopify/InventoryItem/1";
  const saved = {
    data: {
      inventoryItemUpdate: {
        inventoryItem: { id: ITEM, unitCost: { amount: "1.25", currencyCode: "EUR" } },
        userErrors: [],
      },
    },
  };

  test("sends the cost for the item and returns null when Shopify saves it", async () => {
    const { graphql, calls } = fakeGraphql({ InventoryItemCostUpdate: [saved] });
    assert.equal(await updateUnitCost(graphql, ITEM, "1.25"), null);
    assert.deepEqual(calls, [
      { operation: "InventoryItemCostUpdate", variables: { id: ITEM, input: { cost: "1.25" } } },
    ]);
  });

  test("returns Shopify's message when it refuses the change", async () => {
    const { graphql } = fakeGraphql({
      InventoryItemCostUpdate: [
        {
          data: {
            inventoryItemUpdate: {
              inventoryItem: null,
              userErrors: [{ field: ["id"], message: "Inventory item does not exist" }],
            },
          },
        },
      ],
    });
    assert.equal(await updateUnitCost(graphql, ITEM, "1.25"), "Inventory item does not exist");
  });

  test("passes a missing permission on as an access error, and refuses a wrong ID", async () => {
    const { graphql } = fakeGraphql({
      InventoryItemCostUpdate: [
        { errors: [{ message: "Access denied", extensions: { code: "ACCESS_DENIED" } }] },
      ],
    });
    await assert.rejects(updateUnitCost(graphql, ITEM, "1.25"), ShopifyAccessError);
    await assert.rejects(
      updateUnitCost(graphql, "gid://shopify/Product/1", "1.25"),
      ShopifyResponseError,
    );
  });
});

describe("getShopCurrency", () => {
  test("returns the store currency and refuses a missing one", async () => {
    const { graphql } = fakeGraphql({
      ShopCurrency: [{ data: { shop: { currencyCode: "EUR" } } }, { data: { shop: {} } }],
    });
    assert.equal(await getShopCurrency(graphql), "EUR");
    await assert.rejects(getShopCurrency(graphql), ShopifyResponseError);
  });
});
