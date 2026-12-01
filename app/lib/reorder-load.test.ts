import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  loadReorderPage,
  MAX_REORDER_REQUEST_BYTES,
  MAX_SALES_FILE_BYTES,
  readReorderForm,
} from "./reorder-load.ts";
import { PayloadTooLargeError, readFormDataWithLimit } from "./upload.ts";
import type { ReorderSources, SupplierLink } from "./reorder-load.ts";
import type { InventoryItem } from "./shopify/inventory.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";

const id = (n: number) => `gid://shopify/InventoryItem/${n}`;

function stock(n: number, sku: string, vendor: string, available: number, tracked = true): InventoryItem {
  return {
    id: id(n),
    sku,
    tracked,
    unitCost: { amount: "2.50", currencyCode: "EUR" },
    variantId: `gid://shopify/ProductVariant/${n}`,
    displayName: `Item ${n}`,
    productId: `gid://shopify/Product/${n}`,
    vendor,
    levels: [
      { locationId: "l1", locationName: "Main", available, onHand: available, incoming: 0 },
      { locationId: "l2", locationName: "Back", available: 1, onHand: 1, incoming: 2 },
    ],
  };
}

function po(n: number, status: PurchaseOrder["status"], item: number, quantity: number): PurchaseOrder {
  return {
    id: `gid://shopify/InventoryPurchaseOrder/${n}`,
    name: `#PO${n}`,
    status,
    currency: "EUR",
    supplierName: "Kestrel Supply",
    createdAt: "2026-03-02T10:00:00Z",
    orderedAt: status === "DRAFT" ? null : "2026-03-03T09:00:00Z",
    lines: [
      {
        id: `po${n}-1`,
        title: "x",
        variantTitle: null,
        supplierSku: null,
        inventoryItemId: id(item),
        sku: null,
        quantity,
        unitCost: { amount: "2.50", currencyCode: "EUR" },
      },
    ],
  };
}

const link: SupplierLink = {
  inventoryItemId: id(1),
  supplierSku: "K-1",
  packSize: 6,
  leadTimeOverrideDays: null,
  supplier: { id: "s1", name: "Kestrel Supply", leadTimeDays: 10 },
};

function sources(over: Partial<ReorderSources> = {}): ReorderSources & { asked: string[] } {
  const asked: string[] = [];
  const items = [
    stock(1, "JAR", "Kestrel Supply", 4),
    stock(2, "TAPE", "Zephyr Paper", 0),
    stock(3, "GIFT", "Zephyr Paper", 0, false),
  ];
  return {
    asked,
    listSupplierLinks: async () => [link],
    listVendorItemIds: async () => [id(1), id(2), id(3)],
    getInventoryItems: async (ids) => {
      asked.push(...ids);
      return new Map(items.filter((i) => ids.includes(i.id)).map((i) => [i.id, i]));
    },
    listPurchaseOrders: async () => [po(7, "ORDERED", 1, 10), po(8, "DRAFT", 2, 50)],
    listShipments: async (orderId) => {
      asked.push(orderId);
      return [];
    },
    ...over,
  };
}

const form = {
  salesText: "SKU,Units sold\nJAR,30\nTAPE,15\nGIFT,99\n",
  options: { windowDays: 30, coverDays: 20, defaultLeadTimeDays: 14 },
};

describe("loadReorderPage", () => {
  test("combines links, stock over all locations, placed orders and sales", async () => {
    const src = sources();
    const result = await loadReorderPage(src, form);
    assert.ok(result.ok);
    assert.equal(result.currency, "EUR");
    assert.deepEqual(result.sales, { rows: 3, skipped: 0, truncated: false });
    // Each item read once; shipments read only for the placed order.
    assert.deepEqual(src.asked, [id(1), id(2), id(3), "gid://shopify/InventoryPurchaseOrder/7"]);
    const [kestrel, zephyr] = result.page.groups;
    // JAR: 1/day × (10 + 20) = 30 − (5 available + 2 incoming + 10 on #PO7) = 13 → packs of 6 → 18
    assert.equal(kestrel.name, "Kestrel Supply");
    assert.equal(kestrel.lines[0].suggested, 18);
    assert.equal(kestrel.lines[0].onOrderFrom, "10 on #PO7");
    assert.equal(kestrel.lines[0].supplierSku, "K-1");
    // TAPE: 0.5/day × (14 + 20) = 17 − 3 = 14; the draft order counts nothing.
    assert.equal(zephyr.kind, "vendor");
    assert.equal(zephyr.lines[0].suggested, 14);
    // GIFT is not tracked in Shopify: left out.
    assert.equal(result.page.groups.flatMap((g) => g.lines).length, 2);
  });

  test("a sales file without the right columns stops before reading Shopify", async () => {
    const src = sources();
    const result = await loadReorderPage(src, { ...form, salesText: "a,b\n1,2\n" });
    assert.equal(result.ok, false);
    assert.deepEqual(src.asked, []);
  });

  test("a Shopify failure is passed to the caller", async () => {
    const src = sources({
      listPurchaseOrders: async () => {
        throw new Error("throttled");
      },
    });
    await assert.rejects(loadReorderPage(src, form), /throttled/);
  });
});

describe("readReorderForm", () => {
  function formData(fields: Record<string, string | Blob>): FormData {
    const data = new FormData();
    for (const [k, v] of Object.entries(fields)) data.set(k, v);
    return data;
  }
  const file = new Blob(["SKU,Units sold\nA,1\n"], { type: "text/csv" });

  test("reads the file and the days", async () => {
    const result = await readReorderForm(
      formData({ sales: file, windowDays: "90", coverDays: "0" }),
      14,
    );
    assert.ok(result.ok);
    assert.equal(result.form.salesText, "SKU,Units sold\nA,1\n");
    assert.deepEqual(result.form.options, { windowDays: 90, coverDays: 0, defaultLeadTimeDays: 14 });
  });

  test("refuses a missing or empty file and days out of range", async () => {
    const cases: Record<string, string | Blob>[] = [
      { windowDays: "30", coverDays: "30" },
      { sales: new Blob([]), windowDays: "30", coverDays: "30" },
      { sales: file, windowDays: "0", coverDays: "30" },
      { sales: file, windowDays: "30", coverDays: "366" },
      { sales: file, windowDays: "1.5", coverDays: "30" },
    ];
    for (const fields of cases) {
      assert.equal((await readReorderForm(formData(fields), 14)).ok, false, JSON.stringify(Object.keys(fields)));
    }
  });

  test("refuses a file over 5 MB", async () => {
    const big = new Blob([new Uint8Array(5 * 1024 * 1024 + 1)]);
    const result = await readReorderForm(formData({ sales: big, windowDays: "30", coverDays: "30" }), 14);
    assert.deepEqual(result, { ok: false, error: "The sales file is larger than 5 MB" });
  });
});

describe("the request size limit", () => {
  test("a request over the limit is refused before the form is read", async () => {
    const request = new Request("https://example.test/app/reorder", {
      method: "POST",
      headers: {
        "content-type": "multipart/form-data; boundary=x",
        "content-length": String(MAX_REORDER_REQUEST_BYTES + 1),
      },
      body: "--x--",
    });
    await assert.rejects(
      readFormDataWithLimit(request, MAX_REORDER_REQUEST_BYTES),
      PayloadTooLargeError,
    );
  });

  test("leaves room for a sales file at the size limit and the other fields", () => {
    assert.ok(MAX_REORDER_REQUEST_BYTES > MAX_SALES_FILE_BYTES);
  });
});
