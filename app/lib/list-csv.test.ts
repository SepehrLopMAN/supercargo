// Run: node --test app/lib/list-csv.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_CSV_ORDERS,
  invoicesCsv,
  loadPurchaseOrdersCsv,
  purchaseOrdersCsv,
  suppliersCsv,
} from "./list-csv.ts";
import { ShopifyThrottledError } from "./shopify/client.ts";
import type {
  PurchaseOrder,
  PurchaseOrderSummary,
} from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

const ITEM = "gid://shopify/InventoryItem/1";

/** The file's rows without the byte order mark, split into cells (test data has no quotes). */
function rows(csv: string): string[][] {
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.ok(csv.endsWith("\r\n"));
  return csv
    .slice(1, -2)
    .split("\r\n")
    .map((line) => line.split(","));
}

function order(
  n: number,
  overrides: Partial<PurchaseOrder> = {},
): PurchaseOrder {
  const day = String(n).padStart(2, "0");
  return {
    id: `gid://shopify/InventoryPurchaseOrder/${n}`,
    name: `#PO${n}`,
    status: "ORDERED",
    currency: "GBP",
    supplierName: "Kestrel Supply",
    createdAt: `2026-01-${day}T08:00:00Z`,
    orderedAt: `2026-01-${day}T09:00:00Z`,
    lines: [
      {
        id: `line-${n}`,
        title: "Mug",
        variantTitle: "Blue",
        supplierSku: "KS-100",
        inventoryItemId: ITEM,
        sku: "MUG-B",
        quantity: 10,
        unitCost: { amount: "2.5", currencyCode: "GBP" },
      },
    ],
    ...overrides,
  };
}

const shipment = (
  accepted: number,
  rejected: number,
  unreceived: number,
): Shipment => ({
  id: "gid://shopify/InventoryShipment/1",
  name: "#S1",
  status: unreceived > 0 ? "IN_TRANSIT" : "RECEIVED",
  transferId: "gid://shopify/InventoryTransfer/1",
  lines: [
    {
      id: "shipment-line-1",
      inventoryItemId: ITEM,
      quantity: accepted + rejected + unreceived,
      accepted,
      rejected,
      unreceived,
    },
  ],
});

function summary(o: PurchaseOrder): PurchaseOrderSummary {
  return {
    id: o.id,
    name: o.name,
    status: o.status,
    currency: o.currency,
    supplierName: o.supplierName,
    createdAt: o.createdAt,
    orderedAt: o.orderedAt,
  };
}

describe("purchaseOrdersCsv", () => {
  test("one row per line with receiving, unit cost as a padded decimal and the order's date", () => {
    const csv = purchaseOrdersCsv([
      { order: order(3), shipments: [shipment(5, 1, 2)] },
    ]);
    assert.deepEqual(rows(csv), [
      [
        "Purchase order",
        "Supplier",
        "Date",
        "Order status",
        "Currency",
        "Item",
        "SKU",
        "Supplier SKU",
        "Unit cost",
        "Ordered",
        "Accepted",
        "Rejected",
        "In transit",
        "Not shipped",
        "Extra received",
        "Line status",
      ],
      [
        "#PO3",
        "Kestrel Supply",
        "2026-01-03",
        "Partially received",
        "GBP",
        "Mug · Blue",
        "MUG-B",
        "KS-100",
        "2.50",
        "10",
        "5",
        "1",
        "2",
        "2",
        "0",
        "Partial",
      ],
    ]);
  });

  test("a draft without lines gets one row with the order only", () => {
    const draft = order(4, { status: "DRAFT", orderedAt: null, lines: [] });
    const [, row] = rows(purchaseOrdersCsv([{ order: draft, shipments: [] }]));
    assert.deepEqual(row.slice(0, 5), [
      "#PO4",
      "Kestrel Supply",
      "2026-01-04",
      "Draft",
      "GBP",
    ]);
    assert.ok(row.slice(5).every((cell) => cell === ""));
    assert.equal(row.length, 16);
  });

  test("over-delivery, a deleted product and a missing cost or supplier", () => {
    const o = order(5, {
      supplierName: null,
      lines: [
        { ...order(5).lines[0], unitCost: null },
        {
          ...order(5).lines[0],
          id: "gone",
          inventoryItemId: null,
          title: null,
          variantTitle: null,
        },
      ],
    });
    const [, first, second] = rows(
      purchaseOrdersCsv([{ order: o, shipments: [shipment(12, 0, 0)] }]),
    );
    assert.equal(first[1], "");
    assert.equal(first[8], "");
    assert.equal(first[10], "12");
    assert.equal(first[14], "2");
    assert.equal(first[15], "Received");
    assert.equal(second[15], "Product deleted");
  });

  test("no orders: the header only", () => {
    assert.equal(rows(purchaseOrdersCsv([])).length, 1);
  });
});

describe("loadPurchaseOrdersCsv", () => {
  test("every order, newest first, shipments read only for placed orders", async () => {
    const orders = [order(1), order(9), order(5, { status: "DRAFT" })];
    const shipmentsRead: string[] = [];
    const result = await loadPurchaseOrdersCsv({
      listSummaries: async () => orders.map(summary),
      getOrders: async (ids) => orders.filter((o) => ids.includes(o.id)),
      listShipments: async (id) => {
        shipmentsRead.push(id);
        return [];
      },
    });
    assert.ok(result.ok);
    assert.deepEqual(
      rows(result.csv)
        .slice(1)
        .map((r) => r[0]),
      ["#PO9", "#PO5", "#PO1"],
    );
    assert.deepEqual(shipmentsRead, [orders[1].id, orders[0].id]);
  });

  test("an order deleted between the two reads is left out", async () => {
    const result = await loadPurchaseOrdersCsv({
      listSummaries: async () => [summary(order(1)), summary(order(2))],
      getOrders: async () => [order(1)],
      listShipments: async () => [],
    });
    assert.ok(result.ok);
    assert.deepEqual(
      rows(result.csv)
        .slice(1)
        .map((r) => r[0]),
      ["#PO1"],
    );
  });

  test("more orders than a download covers: a limit problem, nothing else read", async () => {
    let linesRead = false;
    const many = Array.from({ length: MAX_CSV_ORDERS + 1 }, (_, i) =>
      summary(order((i % 28) + 1)),
    );
    const result = await loadPurchaseOrdersCsv({
      listSummaries: async () => many,
      getOrders: async () => {
        linesRead = true;
        return [];
      },
      listShipments: async () => [],
    });
    assert.deepEqual(result, { ok: false, problem: "limit" });
    assert.equal(linesRead, false);
  });

  test("a Shopify failure is reported with what was read and becomes a problem", async () => {
    const reported: string[] = [];
    const result = await loadPurchaseOrdersCsv({
      listSummaries: async () => [summary(order(1))],
      getOrders: async () => [order(1)],
      listShipments: async () => {
        throw new ShopifyThrottledError(3);
      },
      reportFailure: (what) => {
        reported.push(what);
      },
    });
    assert.deepEqual(result, { ok: false, problem: "throttled" });
    assert.deepEqual(reported, ["shipments of purchase order #PO1"]);
  });

  test("any other error is rethrown", async () => {
    await assert.rejects(
      loadPurchaseOrdersCsv({
        listSummaries: async () => {
          throw new Error("boom");
        },
        getOrders: async () => [],
        listShipments: async () => [],
      }),
      /boom/,
    );
  });
});

describe("suppliersCsv", () => {
  test("name, email, lead time and other spellings", () => {
    const csv = suppliersCsv([
      {
        name: "Kestrel Supply",
        email: "orders@kestrel.example",
        leadTimeDays: 14,
        aliases: [{ name: "Kestrel Ltd" }, { name: "KESTREL" }],
      },
      { name: "Osprey Goods", email: null, leadTimeDays: null, aliases: [] },
    ]);
    assert.deepEqual(rows(csv), [
      ["Supplier", "Email", "Lead time (days)", "Other spellings"],
      [
        "Kestrel Supply",
        "orders@kestrel.example",
        "14",
        "Kestrel Ltd; KESTREL",
      ],
      ["Osprey Goods", "", "", ""],
    ]);
  });

  test("a name with a comma is quoted and one that looks like a formula is escaped", () => {
    const csv = suppliersCsv([
      {
        name: "Smith, Jones",
        email: null,
        leadTimeDays: null,
        aliases: [{ name: "=cmd" }],
      },
    ]);
    assert.ok(csv.includes('"Smith, Jones",,,\'=cmd\r\n'));
  });

  test("no suppliers: the header only", () => {
    assert.equal(rows(suppliersCsv([])).length, 1);
  });
});

describe("invoicesCsv", () => {
  const base = {
    purchaseOrderName: "#PO3",
    fileName: "invoice-7.pdf",
    fileType: "pdf",
    status: "approved",
    createdAt: new Date("2026-11-02T10:00:00Z"),
    invoiceNo: "INV-7",
    invoiceDate: "2026-10-30",
    currency: "GBP",
    subtotal: "100.00",
    tax: "20.00",
    shipping: "5.00",
    total: "125.00",
    approvedAt: new Date("2026-11-03T23:59:00Z"),
    fileDeletedAt: new Date("2026-12-03T01:00:00Z"),
  };

  test("status in words, read values as decimal strings, dates as YYYY-MM-DD", () => {
    assert.deepEqual(rows(invoicesCsv([base])), [
      [
        "Purchase order",
        "File",
        "File type",
        "Status",
        "Uploaded on",
        "Invoice number",
        "Invoice date",
        "Currency",
        "Subtotal",
        "Tax",
        "Shipping",
        "Total",
        "Approved on",
        "File deleted on",
      ],
      [
        "#PO3",
        "invoice-7.pdf",
        "PDF",
        "Approved",
        "2026-11-02",
        "INV-7",
        "2026-10-30",
        "GBP",
        "100.00",
        "20.00",
        "5.00",
        "125.00",
        "2026-11-03",
        "2026-12-03",
      ],
    ]);
  });

  test("an unread invoice has empty values", () => {
    const [, row] = rows(
      invoicesCsv([
        {
          ...base,
          status: "uploaded",
          invoiceNo: null,
          invoiceDate: null,
          currency: null,
          subtotal: null,
          tax: null,
          shipping: null,
          total: null,
          approvedAt: null,
          fileDeletedAt: null,
        },
      ]),
    );
    assert.equal(row[3], "Uploaded");
    assert.ok(row.slice(5).every((cell) => cell === ""));
  });

  test("no invoices: the header only", () => {
    assert.equal(rows(invoicesCsv([])).length, 1);
  });
});
