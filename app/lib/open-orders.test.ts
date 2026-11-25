// Run: node --test app/lib/open-orders.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  CHECKS_PER_LOAD,
  SETTLED_RECHECK_DAYS,
  checksFromRows,
  loadOpenOrders,
  planChecks,
  MAX_REMEMBERED_TEXT,
  toOrderCheck,
} from "./open-orders.ts";
import type {
  OpenOrderSources,
  OrderCheck,
  StoredCheck,
} from "./open-orders.ts";
import type {
  PurchaseOrderLineRow,
  PurchaseOrderRow,
} from "./purchase-orders-page.ts";
import { ShopifyAccessError, ShopifyThrottledError } from "./shopify/client.ts";
import type {
  PurchaseOrder,
  PurchaseOrderSummary,
} from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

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

const NOW = new Date("2026-03-01T12:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

const gid = (n: number) => `gid://shopify/InventoryPurchaseOrder/${n}`;

function line(
  overrides: Partial<PurchaseOrderLineRow> = {},
): PurchaseOrderLineRow {
  return {
    id: "line-1",
    title: "Mug",
    supplierSku: null,
    unitCost: null,
    ordered: 10,
    accepted: 0,
    rejected: 0,
    inTransit: 0,
    notShipped: 10,
    overReceived: 0,
    status: "none",
    matchable: true,
    ...overrides,
  };
}

/** A row whose single line carries the same numbers as its totals, unless lines are given. */
function row(
  n: number,
  status: PurchaseOrderRow["status"],
  totals: Partial<PurchaseOrderRow["totals"]> = {},
  lines?: PurchaseOrderLineRow[],
): PurchaseOrderRow {
  const all = {
    ordered: 10,
    accepted: 0,
    rejected: 0,
    inTransit: 0,
    ...totals,
  };
  return {
    id: gid(n),
    name: `#PO${n}`,
    supplierName: "Acme Trading",
    date: `2026-01-${String(n).padStart(2, "0")}`,
    status,
    totals: all,
    lines: lines ?? [line(all)],
    unexpectedItems: 0,
  };
}

function summary(
  n: number,
  status: PurchaseOrderSummary["status"] = "ORDERED",
): PurchaseOrderSummary {
  const day = String(n).padStart(2, "0");
  return {
    id: gid(n),
    name: `#PO${n}`,
    status,
    currency: "GBP",
    supplierName: "Acme Trading",
    createdAt: `2026-01-${day}T08:00:00Z`,
    orderedAt: status === "DRAFT" ? null : `2026-01-${day}T09:00:00Z`,
  };
}

function order(
  n: number,
  status: PurchaseOrder["status"] = "ORDERED",
): PurchaseOrder {
  return {
    ...summary(n, status),
    lines: [
      {
        id: `line-${n}`,
        title: "Mug",
        variantTitle: null,
        supplierSku: null,
        inventoryItemId: "gid://shopify/InventoryItem/1",
        sku: null,
        quantity: 10,
        unitCost: null,
      },
    ],
  };
}

function stored(
  n: number,
  state: "waiting" | "settled",
  daysAgo: number,
): StoredCheck {
  return {
    purchaseOrderId: gid(n),
    state,
    name: `#PO${n}`,
    supplierName: "Acme Trading",
    date: `2026-01-${String(n).padStart(2, "0")}`,
    ordered: 10,
    accepted: state === "settled" ? 10 : 0,
    rejected: 0,
    inTransit: 0,
    checkedAt: new Date(NOW.getTime() - daysAgo * DAY_MS),
  };
}

/** Every inventory item of the order fully accepted. */
function receivedAll(): Shipment[] {
  return [
    {
      id: "gid://shopify/InventoryShipment/1",
      name: "#T1-1",
      status: "RECEIVED",
      transferId: "gid://shopify/InventoryTransfer/1",
      lines: [
        {
          id: "gid://shopify/InventoryShipmentLineItem/1",
          inventoryItemId: "gid://shopify/InventoryItem/1",
          quantity: 10,
          accepted: 10,
          rejected: 0,
          unreceived: 0,
        },
      ],
    },
  ];
}

describe("toOrderCheck", () => {
  test("a placed order with units still to come is waiting; received or rejected ones are settled", () => {
    assert.equal(toOrderCheck(row(1, "not_received")).state, "waiting");
    assert.equal(
      toOrderCheck(row(2, "partially_received", { accepted: 4, inTransit: 6 }))
        .state,
      "waiting",
    );
    assert.equal(
      toOrderCheck(row(3, "received", { accepted: 10 })).state,
      "settled",
    );
    // Rejected units count as arrived: nothing more is expected for them.
    assert.equal(
      toOrderCheck(row(4, "received", { accepted: 8, rejected: 2 })).state,
      "settled",
    );
    assert.deepEqual(toOrderCheck(row(5, "not_received")), {
      purchaseOrderId: gid(5),
      state: "waiting",
      name: "#PO5",
      supplierName: "Acme Trading",
      date: "2026-01-05",
      totals: { ordered: 10, accepted: 0, rejected: 0, inTransit: 0 },
    });
  });

  test("cuts names from Shopify to the length that can be stored", () => {
    const long = { ...row(6, "not_received"), supplierName: "S".repeat(300) };
    const check = toOrderCheck({ ...long, name: "N".repeat(300) });
    assert.equal(check.name.length, MAX_REMEMBERED_TEXT);
    assert.equal(check.supplierName?.length, MAX_REMEMBERED_TEXT);
    assert.equal(
      toOrderCheck({ ...row(7, "not_received"), supplierName: null })
        .supplierName,
      null,
    );
  });

  test("an order that can never be completed is settled", () => {
    // The only outstanding line belongs to a deleted product: no shipment can match it.
    const deleted = row(
      3,
      "partially_received",
      { ordered: 15, accepted: 10 },
      [
        line({ id: "a", accepted: 10, status: "received" }),
        line({ id: "b", ordered: 5, matchable: false }),
      ],
    );
    assert.equal(toOrderCheck(deleted).state, "settled");
    // Placed without any line, and placed with a zero quantity: nothing to receive.
    assert.equal(
      toOrderCheck(row(2, "not_received", { ordered: 0 }, [])).state,
      "settled",
    );
    assert.equal(
      toOrderCheck(
        row(1, "not_received", { ordered: 0 }, [line({ ordered: 0 })]),
      ).state,
      "settled",
    );
  });

  test("an order with one deleted product still waits while another line is outstanding", () => {
    const order = row(1, "not_received", { ordered: 15 }, [
      line({ id: "a" }),
      line({ id: "b", ordered: 5, matchable: false }),
    ]);
    assert.equal(toOrderCheck(order).state, "waiting");
  });

  test("checksFromRows leaves drafts out", () => {
    assert.deepEqual(
      checksFromRows([row(2, "draft"), row(1, "not_received")]).map(
        (check) => check.purchaseOrderId,
      ),
      [gid(1)],
    );
  });
});

describe("planChecks", () => {
  test("checks never-checked orders newest first, up to the budget", () => {
    const summaries = Array.from({ length: 30 }, (_, i) => summary(i + 1));
    const plan = planChecks(summaries, [], NOW, 20);
    assert.equal(plan.check.length, 20);
    assert.equal(plan.check[0], gid(30));
    assert.equal(plan.check[19], gid(11));
    assert.equal(plan.unchecked, 10);
    assert.deepEqual(plan.forget, []);
  });

  test("drafts are never checked, and checks of orders gone or back to draft are forgotten", () => {
    const plan = planChecks(
      [summary(1), summary(2, "DRAFT")],
      [stored(2, "waiting", 0), stored(3, "settled", 0)],
      NOW,
    );
    assert.deepEqual(plan.check, [gid(1)]);
    assert.deepEqual(plan.forget, [gid(2), gid(3)]);
    assert.equal(plan.unchecked, 0);
  });

  test("half the budget refreshes waiting orders before new ones, stalest first", () => {
    const summaries = Array.from({ length: 40 }, (_, i) => summary(i + 1));
    const waiting = Array.from({ length: 12 }, (_, i) =>
      stored(i + 1, "waiting", i),
    );
    const plan = planChecks(summaries, waiting, NOW, 20);
    // Waiting #12 was checked longest ago.
    assert.deepEqual(plan.check.slice(0, 10), [
      gid(12),
      gid(11),
      gid(10),
      gid(9),
      gid(8),
      gid(7),
      gid(6),
      gid(5),
      gid(4),
      gid(3),
    ]);
    // Then the newest never-checked orders.
    assert.deepEqual(plan.check.slice(10, 12), [gid(40), gid(39)]);
    assert.equal(plan.check.length, 20);
    assert.equal(plan.unchecked, 28 - 10);
  });

  test("with every order known, the budget refreshes waiting ones, then rechecks old settled ones", () => {
    const summaries = [1, 2, 3, 4].map((n) => summary(n));
    const plan = planChecks(
      summaries,
      [
        stored(1, "waiting", 0),
        stored(2, "settled", SETTLED_RECHECK_DAYS + 1),
        stored(3, "settled", SETTLED_RECHECK_DAYS - 1),
        stored(4, "waiting", 2),
      ],
      NOW,
    );
    assert.deepEqual(plan.check, [gid(4), gid(1), gid(2)]);
    assert.equal(plan.unchecked, 0);
  });

  test("a store's checks are bounded whatever its size", () => {
    const summaries = Array.from({ length: 5000 }, (_, i) => summary(i + 1));
    const plan = planChecks(summaries, [], NOW);
    assert.equal(plan.check.length, CHECKS_PER_LOAD);
    assert.equal(plan.unchecked, 5000 - CHECKS_PER_LOAD);
  });
});

/** Sources over an in-memory check store. */
function fake(
  orders: PurchaseOrder[],
  shipments: Record<string, Shipment[]> = {},
  initial: StoredCheck[] = [],
) {
  const store = new Map(initial.map((check) => [check.purchaseOrderId, check]));
  const calls = { getOrders: [] as string[][], shipments: [] as string[] };
  const sources: OpenOrderSources = {
    listSummaries: async () => orders.map(withoutLines),
    getOrders: async (ids) => {
      calls.getOrders.push(ids);
      return orders.filter((entry) => ids.includes(entry.id));
    },
    listShipments: async (id) => {
      calls.shipments.push(id);
      return shipments[id] ?? [];
    },
    listChecks: async () => [...store.values()],
    recordChecks: async (checks: OrderCheck[]) => {
      for (const check of checks) {
        store.set(check.purchaseOrderId, {
          purchaseOrderId: check.purchaseOrderId,
          state: check.state,
          name: check.name,
          supplierName: check.supplierName,
          date: check.date,
          ...check.totals,
          checkedAt: NOW,
        });
      }
    },
    forgetChecks: async (ids) => {
      for (const id of ids) store.delete(id);
    },
    now: () => NOW,
  };
  return { sources, store, calls };
}

describe("loadOpenOrders", () => {
  test("finds an old open order within a few loads, then keeps listing it", async () => {
    // 45 placed orders; only the oldest, #1, is still waiting for stock.
    const orders = Array.from({ length: 45 }, (_, i) => order(i + 1));
    const shipments = Object.fromEntries(
      orders.filter((o) => o.name !== "#PO1").map((o) => [o.id, receivedAll()]),
    );
    const { sources, store, calls } = fake(orders, shipments);

    const first = await loadOpenOrders(sources);
    assert.ok(first.ok);
    assert.deepEqual(first.openOrders, []);
    assert.equal(first.checked, CHECKS_PER_LOAD);
    assert.equal(first.unchecked, 45 - CHECKS_PER_LOAD);
    // One call for the lines of this load's orders; shipments per order.
    assert.equal(calls.getOrders.length, 1);
    assert.equal(calls.getOrders[0].length, CHECKS_PER_LOAD);
    assert.equal(calls.shipments.length, CHECKS_PER_LOAD);

    await loadOpenOrders(sources);
    const third = await loadOpenOrders(sources);
    assert.ok(third.ok);
    assert.equal(third.unchecked, 0);
    assert.equal(third.checked, 45);
    assert.deepEqual(
      third.openOrders.map((o) => [o.name, o.status, o.totals.ordered]),
      [["#PO1", "not_received", 10]],
    );
    assert.equal(store.size, 45);

    // Later loads refresh the waiting order and recheck nothing settled within the week.
    calls.shipments.length = 0;
    const fourth = await loadOpenOrders(sources);
    assert.ok(fourth.ok);
    assert.deepEqual(calls.shipments, [gid(1)]);
    assert.deepEqual(
      fourth.openOrders.map((o) => o.name),
      ["#PO1"],
    );
  });

  test("lists remembered waiting orders newest first without checking them all again", async () => {
    const orders = Array.from({ length: 30 }, (_, i) => order(i + 1));
    const initial = orders.map((o, i) => stored(i + 1, "waiting", 30 - i));
    const { sources, calls } = fake(orders, {}, initial);
    const result = await loadOpenOrders(sources);
    assert.ok(result.ok);
    assert.equal(result.openOrders.length, 30);
    assert.equal(result.openOrders[0].name, "#PO30");
    assert.equal(calls.shipments.length, CHECKS_PER_LOAD);
  });

  test("an order that arrived since its last check leaves the list", async () => {
    const po = order(1);
    const { sources, store } = fake([po], { [po.id]: receivedAll() }, [
      stored(1, "waiting", 1),
    ]);
    const result = await loadOpenOrders(sources);
    assert.ok(result.ok);
    assert.deepEqual(result.openOrders, []);
    assert.equal(store.get(po.id)?.state, "settled");
  });

  test("a reopened order is found again by the weekly recheck", async () => {
    const po = order(1);
    const { sources } = fake([po], {}, [
      stored(1, "settled", SETTLED_RECHECK_DAYS),
    ]);
    const result = await loadOpenOrders(sources);
    assert.ok(result.ok);
    assert.deepEqual(
      result.openOrders.map((o) => o.name),
      ["#PO1"],
    );
  });

  test("forgets orders deleted in Shopify or back to draft", async () => {
    const draft = order(2, "DRAFT");
    // #3 is listed but deleted before its lines are read.
    const { sources, store } = fake([draft], {}, [
      stored(2, "waiting", 0),
      stored(4, "waiting", 0),
    ]);
    const listed = sources.listSummaries;
    sources.listSummaries = async () => [...(await listed()), summary(3)];
    const result = await loadOpenOrders(sources);
    assert.ok(result.ok);
    assert.deepEqual(result.openOrders, []);
    assert.equal(result.checked, 0);
    assert.deepEqual([...store.keys()], []);
  });

  test("a Shopify failure is reported; the checks finished before it are kept", async () => {
    const orders = [order(2), order(1)];
    const { sources, store } = fake(orders);
    const reports: string[] = [];
    sources.reportFailure = (what) => {
      reports.push(what);
    };
    sources.listShipments = async (id) => {
      if (id === gid(1)) throw new ShopifyThrottledError(4);
      return [];
    };
    const result = await loadOpenOrders(sources);
    assert.deepEqual(result, { ok: false, problem: "throttled" });
    assert.deepEqual(reports, ["shipments of purchase order #PO1"]);
    assert.deepEqual([...store.keys()], [gid(2)]);

    sources.listSummaries = async () => {
      throw new ShopifyAccessError("denied");
    };
    assert.deepEqual(await loadOpenOrders(sources), {
      ok: false,
      problem: "access",
    });
  });

  test("anything that is not a Shopify API error is rethrown", async () => {
    const { sources } = fake([order(1)]);
    const restart = new Response(null, { status: 401 });
    sources.getOrders = async () => {
      throw restart;
    };
    await assert.rejects(
      loadOpenOrders(sources),
      (e: unknown) => e === restart,
    );
  });
});
