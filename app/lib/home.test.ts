// Run: node --test app/lib/home.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SUPPLIERS_SHOWN, buildHomePage, loadHomePage } from "./home.ts";
import type { SupplierSummary } from "./home.ts";
import { ORDERS_PER_PAGE } from "./purchase-orders-page.ts";
import type {
  PurchaseOrderLineRow,
  PurchaseOrderRow,
  PurchaseOrdersPage,
} from "./purchase-orders-page.ts";
import { ShopifyAccessError } from "./shopify/client.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";

function supplier(
  id: string,
  name: string,
  email: string | null = `${id}@example.test`,
): SupplierSummary {
  return { id, name, email };
}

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
    id: `gid://shopify/InventoryPurchaseOrder/${n}`,
    name: `#PO${n}`,
    supplierName: "Acme Trading",
    date: `2026-01-${String(n).padStart(2, "0")}`,
    status,
    totals: all,
    lines: lines ?? [line(all)],
    unexpectedItems: 0,
  };
}

function page(orders: PurchaseOrderRow[], totalOrders = orders.length) {
  return {
    ok: true,
    orders,
    page: 1,
    pageCount: Math.max(Math.ceil(totalOrders / ORDERS_PER_PAGE), 1),
    totalOrders,
  } satisfies PurchaseOrdersPage;
}

describe("buildHomePage", () => {
  test("nothing found when every supplier has an email and no placed order is waiting", () => {
    const home = buildHomePage(
      [supplier("s1", "Acme"), supplier("s2", "Borealis")],
      page([row(3, "received", { accepted: 10 }), row(2, "draft")]),
    );
    assert.deepEqual(home, {
      noSuppliers: false,
      suppliersMissingEmail: [],
      suppliersMissingEmailTotal: 0,
      openOrders: [],
      ordersChecked: 2,
      ordersUnchecked: 0,
      ordersProblem: null,
      nothingFound: true,
    });
  });

  test("a store with no purchase orders and complete suppliers has nothing to do", () => {
    const home = buildHomePage([supplier("s1", "Acme")], page([]));
    assert.equal(home.nothingFound, true);
    assert.equal(home.ordersChecked, 0);
    assert.equal(home.ordersUnchecked, 0);
  });

  test("no saved suppliers is something to do, not an empty list", () => {
    const home = buildHomePage([], page([]));
    assert.equal(home.noSuppliers, true);
    assert.equal(home.nothingFound, false);
    assert.deepEqual(home.suppliersMissingEmail, []);
  });

  test("lists suppliers without an email in the order given", () => {
    const home = buildHomePage(
      [
        supplier("s1", "Acme", null),
        supplier("s2", "Borealis"),
        supplier("s3", "Cinder", ""),
        supplier("s4", "Dune", "   "),
      ],
      page([]),
    );
    assert.deepEqual(home.suppliersMissingEmail, [
      { id: "s1", name: "Acme" },
      { id: "s3", name: "Cinder" },
      { id: "s4", name: "Dune" },
    ]);
    assert.equal(home.suppliersMissingEmailTotal, 3);
    assert.equal(home.nothingFound, false);
  });

  test("shows a limited number of suppliers and keeps the full count", () => {
    const many = Array.from({ length: SUPPLIERS_SHOWN + 5 }, (_, i) =>
      supplier(`s${i}`, `Supplier ${String(i).padStart(2, "0")}`, null),
    );
    const home = buildHomePage(many, page([]));
    assert.equal(home.suppliersMissingEmail.length, SUPPLIERS_SHOWN);
    assert.equal(home.suppliersMissingEmail[0].id, "s0");
    assert.equal(home.suppliersMissingEmailTotal, SUPPLIERS_SHOWN + 5);
  });

  test("lists placed orders still waiting for stock; drafts and received orders are left out", () => {
    const partial = { ordered: 16, accepted: 13, rejected: 1, inTransit: 2 };
    const home = buildHomePage(
      [supplier("s1", "Acme")],
      page([
        row(5, "draft"),
        row(4, "partially_received", partial),
        row(3, "received", { accepted: 10 }),
        row(2, "not_received"),
      ]),
    );
    assert.deepEqual(home.openOrders, [
      {
        id: "gid://shopify/InventoryPurchaseOrder/4",
        name: "#PO4",
        supplierName: "Acme Trading",
        date: "2026-01-04",
        status: "partially_received",
        totals: partial,
      },
      {
        id: "gid://shopify/InventoryPurchaseOrder/2",
        name: "#PO2",
        supplierName: "Acme Trading",
        date: "2026-01-02",
        status: "not_received",
        totals: { ordered: 10, accepted: 0, rejected: 0, inTransit: 0 },
      },
    ]);
    assert.equal(home.ordersChecked, 4);
    assert.equal(home.nothingFound, false);
  });

  test("rejected units count as arrived: nothing more is expected for them", () => {
    const home = buildHomePage(
      [supplier("s1", "Acme")],
      page([row(1, "received", { accepted: 8, rejected: 2 })]),
    );
    assert.deepEqual(home.openOrders, []);
  });

  test("an order that can never be completed is not listed", () => {
    const home = buildHomePage(
      [supplier("s1", "Acme")],
      page([
        // The only outstanding line belongs to a deleted product: no shipment can match it.
        row(3, "partially_received", { ordered: 15, accepted: 10 }, [
          line({ id: "a", accepted: 10, status: "received" }),
          line({ id: "b", ordered: 5, matchable: false }),
        ]),
        // Placed without any line, and placed with a zero quantity: nothing to receive.
        row(2, "not_received", { ordered: 0 }, []),
        row(1, "not_received", { ordered: 0 }, [line({ ordered: 0 })]),
      ]),
    );
    assert.deepEqual(home.openOrders, []);
    assert.equal(home.nothingFound, true);
  });

  test("an order with one deleted product is still listed while another line is outstanding", () => {
    const home = buildHomePage(
      [supplier("s1", "Acme")],
      page([
        row(1, "not_received", { ordered: 15 }, [
          line({ id: "a" }),
          line({ id: "b", ordered: 5, matchable: false }),
        ]),
      ]),
    );
    assert.deepEqual(
      home.openOrders.map((order) => order.name),
      ["#PO1"],
    );
  });

  test("counts the older orders that were not checked", () => {
    const home = buildHomePage(
      [supplier("s1", "Acme")],
      page([row(2, "received", { accepted: 10 }), row(1, "draft")], 57),
    );
    assert.equal(home.ordersChecked, 2);
    assert.equal(home.ordersUnchecked, 55);
    // Nothing was found, but that is not the same as nothing being open.
    assert.equal(home.nothingFound, true);
  });

  test("a failed purchase order read is a problem, never nothing found", () => {
    const home = buildHomePage([supplier("s1", "Acme")], {
      ok: false,
      problem: "access",
    });
    assert.equal(home.ordersProblem, "access");
    assert.deepEqual(home.openOrders, []);
    assert.equal(home.ordersChecked, 0);
    assert.equal(home.ordersUnchecked, 0);
    assert.equal(home.nothingFound, false);
    // The supplier half of the page is still built.
    assert.equal(home.noSuppliers, false);
    assert.equal(home.suppliersMissingEmailTotal, 0);
  });
});

function order(n: number, status: PurchaseOrder["status"]): PurchaseOrder {
  const day = String(n).padStart(2, "0");
  return {
    id: `gid://shopify/InventoryPurchaseOrder/${n}`,
    name: `#PO${n}`,
    status,
    currency: "GBP",
    supplierName: "Acme Trading",
    createdAt: `2026-01-${day}T08:00:00Z`,
    orderedAt: status === "DRAFT" ? null : `2026-01-${day}T09:00:00Z`,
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

describe("loadHomePage", () => {
  test("reads suppliers and the newest page of orders, and builds the page", async () => {
    const orders = Array.from({ length: ORDERS_PER_PAGE + 3 }, (_, i) =>
      order(i + 1, "ORDERED"),
    );
    const shipmentCalls: string[] = [];
    const home = await loadHomePage({
      listSuppliers: async () => [supplier("s1", "Acme", null)],
      orders: {
        listOrders: async () => orders,
        listShipments: async (id) => {
          shipmentCalls.push(id);
          return [];
        },
      },
    });
    assert.equal(home.suppliersMissingEmailTotal, 1);
    assert.equal(home.openOrders.length, ORDERS_PER_PAGE);
    // Newest first, and shipments are read for that page only.
    assert.equal(home.openOrders[0].name, `#PO${ORDERS_PER_PAGE + 3}`);
    assert.equal(shipmentCalls.length, ORDERS_PER_PAGE);
    assert.equal(home.ordersUnchecked, 3);
  });

  test("a Shopify failure keeps the supplier half and is reported", async () => {
    const reports: string[] = [];
    const home = await loadHomePage({
      listSuppliers: async () => [supplier("s1", "Acme", null)],
      orders: {
        listOrders: async () => {
          throw new ShopifyAccessError("denied");
        },
        listShipments: async () => [],
        reportFailure: (what) => {
          reports.push(what);
        },
      },
    });
    assert.equal(home.ordersProblem, "access");
    assert.equal(home.suppliersMissingEmailTotal, 1);
    assert.deepEqual(reports, ["purchase orders"]);
  });

  test("an error that is not a Shopify failure is not swallowed", async () => {
    const empty = { listOrders: async () => [], listShipments: async () => [] };
    await assert.rejects(
      loadHomePage({
        listSuppliers: async () => {
          throw new TypeError("bug");
        },
        orders: empty,
      }),
      TypeError,
    );
    const restart = new Response(null, { status: 401 });
    await assert.rejects(
      loadHomePage({
        listSuppliers: async () => [],
        orders: {
          ...empty,
          listOrders: async () => {
            throw restart;
          },
        },
      }),
      (error: unknown) => error === restart,
    );
  });
});
