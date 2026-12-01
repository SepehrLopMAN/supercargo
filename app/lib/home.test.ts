// Run: node --test app/lib/home.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { INVOICES_SHOWN, SUPPLIERS_SHOWN, buildHomePage, loadHomePage } from "./home.ts";
import type { OpenOrder, SupplierSummary } from "./home.ts";
import type { OpenOrderSources, OpenOrdersResult } from "./open-orders.ts";
import { ShopifyAccessError } from "./shopify/client.ts";

function supplier(
  id: string,
  name: string,
  email: string | null = `${id}@example.test`,
): SupplierSummary {
  return { id, name, email };
}

function open(n: number, accepted = 0): OpenOrder {
  return {
    id: `gid://shopify/InventoryPurchaseOrder/${n}`,
    name: `#PO${n}`,
    supplierName: "Acme Trading",
    date: `2026-01-${String(n).padStart(2, "0")}`,
    status: accepted > 0 ? "partially_received" : "not_received",
    totals: { ordered: 10, accepted, rejected: 0, inTransit: 0 },
  };
}

function found(
  openOrders: OpenOrder[],
  checked = openOrders.length,
  unchecked = 0,
): OpenOrdersResult {
  return { ok: true, openOrders, checked, unchecked };
}

function waiting(id: string, status: string, day: string) {
  return {
    id,
    status,
    purchaseOrderName: `#PO-${id}`,
    fileName: `${id}.pdf`,
    createdAt: new Date(`${day}T08:00:00Z`),
  };
}

describe("buildHomePage: invoices waiting", () => {
  test("lists each invoice with the step it waits for, and counts the ones not shown", () => {
    const home = buildHomePage([supplier("s1", "Acme")], found([]), {
      invoices: [
        waiting("i1", "uploaded", "2026-11-01"),
        waiting("i2", "read", "2026-11-02"),
        waiting("i3", "reviewed", "2026-11-03"),
      ],
      total: 14,
    });
    assert.deepEqual(home.invoicesWaiting, [
      { id: "i1", purchaseOrderName: "#PO-i1", fileName: "i1.pdf", uploadedOn: "2026-11-01", next: "Read the invoice" },
      { id: "i2", purchaseOrderName: "#PO-i2", fileName: "i2.pdf", uploadedOn: "2026-11-02", next: "Decide on the differences" },
      { id: "i3", purchaseOrderName: "#PO-i3", fileName: "i3.pdf", uploadedOn: "2026-11-03", next: "Ready to approve" },
    ]);
    assert.equal(home.invoicesWaitingTotal, 14);
    assert.equal(home.nothingFound, false);
  });

  test(`shows at most ${INVOICES_SHOWN}`, () => {
    const many = Array.from({ length: INVOICES_SHOWN + 2 }, (_, i) =>
      waiting(`i${i}`, "read", "2026-11-01"),
    );
    const home = buildHomePage([supplier("s1", "Acme")], found([]), { invoices: many, total: many.length });
    assert.equal(home.invoicesWaiting.length, INVOICES_SHOWN);
    assert.equal(home.invoicesWaitingTotal, INVOICES_SHOWN + 2);
  });

  test("loadHomePage asks for the first invoices waiting", async () => {
    const limits: number[] = [];
    const home = await loadHomePage({
      listSuppliers: async () => [supplier("s1", "Acme")],
      listWaitingInvoices: async (limit) => {
        limits.push(limit);
        return { invoices: [waiting("i1", "reviewed", "2026-11-05")], total: 1 };
      },
      orders: noOrders(),
    });
    assert.deepEqual(limits, [INVOICES_SHOWN]);
    assert.equal(home.invoicesWaiting[0].next, "Ready to approve");
  });
});

describe("buildHomePage", () => {
  test("nothing found when every supplier has an email and no placed order is waiting", () => {
    const home = buildHomePage(
      [supplier("s1", "Acme"), supplier("s2", "Borealis")],
      found([], 2),
    );
    assert.deepEqual(home, {
      noSuppliers: false,
      suppliersMissingEmail: [],
      suppliersMissingEmailTotal: 0,
      invoicesWaiting: [],
      invoicesWaitingTotal: 0,
      openOrders: [],
      ordersChecked: 2,
      ordersUnchecked: 0,
      ordersProblem: null,
      nothingFound: true,
    });
  });

  test("a store with no purchase orders and complete suppliers has nothing to do", () => {
    const home = buildHomePage([supplier("s1", "Acme")], found([]));
    assert.equal(home.nothingFound, true);
    assert.equal(home.ordersChecked, 0);
    assert.equal(home.ordersUnchecked, 0);
  });

  test("no saved suppliers is something to do, not an empty list", () => {
    const home = buildHomePage([], found([]));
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
      found([]),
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
    const home = buildHomePage(many, found([]));
    assert.equal(home.suppliersMissingEmail.length, SUPPLIERS_SHOWN);
    assert.equal(home.suppliersMissingEmail[0].id, "s0");
    assert.equal(home.suppliersMissingEmailTotal, SUPPLIERS_SHOWN + 5);
  });

  test("lists the open orders as found", () => {
    const orders = [open(4, 3), open(2)];
    const home = buildHomePage([supplier("s1", "Acme")], found(orders, 7));
    assert.deepEqual(home.openOrders, orders);
    assert.equal(home.ordersChecked, 7);
    assert.equal(home.nothingFound, false);
  });

  test("counts the orders not checked yet", () => {
    const home = buildHomePage([supplier("s1", "Acme")], found([], 20, 55));
    assert.equal(home.ordersChecked, 20);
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

/** Order sources for a store without purchase orders. */
function noOrders(): OpenOrderSources {
  return {
    listSummaries: async () => [],
    getOrders: async () => [],
    listShipments: async () => [],
    listChecks: async () => [],
    recordChecks: async () => {},
    forgetChecks: async () => {},
  };
}

describe("loadHomePage", () => {
  test("reads suppliers and the open orders, and builds the page", async () => {
    const orders = noOrders();
    orders.listSummaries = async () => [
      {
        id: "gid://shopify/InventoryPurchaseOrder/1",
        name: "#PO1",
        status: "ORDERED",
        currency: "GBP",
        supplierName: "Acme Trading",
        createdAt: "2026-01-01T08:00:00Z",
        orderedAt: "2026-01-01T09:00:00Z",
      },
    ];
    orders.listChecks = async () => [
      {
        purchaseOrderId: "gid://shopify/InventoryPurchaseOrder/1",
        state: "waiting",
        name: "#PO1",
        supplierName: "Acme Trading",
        date: "2026-01-01",
        ordered: 10,
        accepted: 0,
        rejected: 0,
        inTransit: 0,
        checkedAt: new Date(),
      },
    ];
    // Deleted before its lines were read: forgotten, not listed.
    const forgotten: string[] = [];
    orders.forgetChecks = async (ids) => {
      forgotten.push(...ids);
    };
    const home = await loadHomePage({
      listSuppliers: async () => [supplier("s1", "Acme", null)],
      listWaitingInvoices: async () => ({ invoices: [], total: 0 }),
      orders,
    });
    assert.equal(home.suppliersMissingEmailTotal, 1);
    assert.deepEqual(home.openOrders, []);
    assert.deepEqual(forgotten, ["gid://shopify/InventoryPurchaseOrder/1"]);
  });

  test("a Shopify failure keeps the supplier half and is reported", async () => {
    const reports: string[] = [];
    const home = await loadHomePage({
      listSuppliers: async () => [supplier("s1", "Acme", null)],
      listWaitingInvoices: async () => ({ invoices: [], total: 0 }),
      orders: {
        ...noOrders(),
        listSummaries: async () => {
          throw new ShopifyAccessError("denied");
        },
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
    await assert.rejects(
      loadHomePage({
        listSuppliers: async () => {
          throw new TypeError("bug");
        },
        listWaitingInvoices: async () => ({ invoices: [], total: 0 }),
        orders: noOrders(),
      }),
      TypeError,
    );
    const restart = new Response(null, { status: 401 });
    await assert.rejects(
      loadHomePage({
        listSuppliers: async () => [],
        listWaitingInvoices: async () => ({ invoices: [], total: 0 }),
        orders: {
          ...noOrders(),
          listSummaries: async () => {
            throw restart;
          },
        },
      }),
      (error: unknown) => error === restart,
    );
  });
});
