import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { OnOrderEntry } from "./on-order.ts";
import {
  buildReorderPage,
  csvCell,
  parseQuantity,
  purchaseOrderCsv,
  reorderLine,
} from "./reorder-page.ts";
import type { ReorderItem, ReorderOptions } from "./reorder-page.ts";

const options: ReorderOptions = { windowDays: 30, coverDays: 30, defaultLeadTimeDays: 14 };

const kestrel = { id: "s1", name: "Kestrel Supply", leadTimeDays: 10 };

function item(over: Partial<ReorderItem> = {}): ReorderItem {
  return {
    inventoryItemId: "gid://shopify/InventoryItem/1",
    title: "Glass Jar 250 ml",
    sku: "JAR-250",
    vendor: "Kestrel Supply",
    supplier: kestrel,
    supplierSku: "K-JAR",
    packSize: 1,
    leadTimeOverrideDays: null,
    available: 20,
    incoming: 0,
    unitCost: "1.25",
    ...over,
  };
}

const sales = new Map([["jar-250", 60]]);

function onOrder(units: number, id = "gid://shopify/InventoryItem/1"): Map<string, OnOrderEntry> {
  return new Map([
    [id, { inventoryItemId: id, units, orders: [{ id: "po1", name: "#PO3", units }] }],
  ]);
}

describe("reorderLine", () => {
  test("uses the supplier's lead time and shows the numbers it came from", () => {
    // 2 a day × (10 + 30) = 80 − 20 available = 60
    const line = reorderLine(item(), undefined, sales, options);
    assert.equal(line.suggested, 60);
    assert.equal(line.leadTimeDays, 10);
    assert.equal(line.leadTimeFrom, "supplier");
    assert.equal(
      line.why,
      "Sold 60 in 30 days (2.00 a day); needs 80 for 10 days' lead time (supplier) + 30 days' cover; has 20 available, 0 incoming, 0 on order → 60 units",
    );
  });

  test("the item's lead time overrides the supplier's", () => {
    const line = reorderLine(item({ leadTimeOverrideDays: 20 }), undefined, sales, options);
    assert.equal(line.leadTimeFrom, "item");
    assert.equal(line.suggested, 80);
  });

  test("falls back to the default lead time without supplier or item lead time", () => {
    const line = reorderLine(
      item({ supplier: { ...kestrel, leadTimeDays: null } }),
      undefined,
      sales,
      options,
    );
    assert.equal(line.leadTimeFrom, "default");
    assert.equal(line.leadTimeDays, 14);
    assert.equal(line.suggested, 68);
  });

  test("rounds up to the pack size and says so", () => {
    const line = reorderLine(item({ packSize: 24 }), undefined, sales, options);
    assert.equal(line.suggested, 72);
    assert.match(line.why, /rounded up to packs of 24 → 72 units$/);
  });

  test("stock on an open purchase order lowers the suggestion and is named", () => {
    const line = reorderLine(item(), onOrder(12).get(item().inventoryItemId), sales, options);
    assert.equal(line.onOrder, 12);
    assert.equal(line.onOrderFrom, "12 on #PO3");
    assert.equal(line.suggested, 48);
  });

  test("an item the sales file doesn't list has no sales and suggests nothing", () => {
    const line = reorderLine(item({ sku: "OTHER" }), undefined, sales, options);
    assert.equal(line.unitsSold, null);
    assert.equal(line.suggested, 0);
    assert.match(line.why, /^No sales recorded;/);
  });

  test("an item without a SKU can't be matched to sales", () => {
    assert.equal(reorderLine(item({ sku: null }), undefined, sales, options).unitsSold, null);
  });
});

describe("buildReorderPage", () => {
  test("groups saved suppliers, then vendors, then no supplier; leaves out items with enough", () => {
    const items = [
      item({ inventoryItemId: "a", sku: "A", vendor: "", supplier: null, title: "Twine" }),
      item({ inventoryItemId: "b", sku: "B", vendor: "Zephyr Paper", supplier: null, title: "Box" }),
      item({ inventoryItemId: "c", sku: "C", title: "Jar" }),
      item({ inventoryItemId: "d", sku: "D", available: 500, title: "Lid" }),
      item({ inventoryItemId: "e", sku: "E", title: "Label" }),
      item({ inventoryItemId: "f", sku: "F", vendor: " zephyr paper ", supplier: null, title: "Tape" }),
    ];
    const page = buildReorderPage(
      items,
      new Map(),
      new Map([["a", 30], ["b", 30], ["c", 30], ["d", 30], ["f", 60]]),
      options,
    );
    assert.deepEqual(
      page.groups.map((g) => [g.key, g.name, g.lines.map((l) => l.title), g.totalUnits]),
      [
        ["supplier:s1", "Kestrel Supply", ["Jar"], 20],
        ["vendor:zephyr paper", "Zephyr Paper", ["Tape", "Box"], 92],
        ["none", "No supplier", ["Twine"], 24],
      ],
    );
    assert.equal(page.enough, 1);
    assert.equal(page.noSales, 1);
  });

  test("an item fully covered by an open purchase order needs nothing", () => {
    const page = buildReorderPage([item()], onOrder(60), sales, options);
    assert.equal(page.groups.length, 0);
    assert.equal(page.enough, 1);
  });
});

describe("parseQuantity", () => {
  test("empty keeps the suggestion; whole numbers from 0 are read", () => {
    assert.equal(parseQuantity("  "), null);
    assert.equal(parseQuantity(" 12 "), 12);
    assert.equal(parseQuantity("0"), 0);
  });

  test("refuses negative, decimal, text or huge quantities", () => {
    for (const value of ["-1", "1.5", "abc", "1000001", "1e3"]) {
      assert.equal(parseQuantity(value), "invalid", value);
    }
  });
});

describe("purchaseOrderCsv", () => {
  const page = buildReorderPage(
    [
      item({ inventoryItemId: "a", sku: "A", title: "Jar, small" }),
      item({ inventoryItemId: "b", sku: "B", title: "=Lid", supplierSku: null, unitCost: null }),
    ],
    new Map(),
    new Map([["a", 30], ["b", 60]]),
    options,
  );
  const group = page.groups[0];

  test("lists each line with the suggestion or the merchant's quantity", () => {
    assert.equal(
      purchaseOrderCsv(group, new Map([["a", 25]])),
      "SKU,Supplier SKU,Product,Quantity,Cost\r\nB,,'=Lid,60,\r\nA,K-JAR,\"Jar, small\",25,1.25\r\n",
    );
  });

  test("leaves out lines set to 0, and returns null when none is left", () => {
    assert.equal(
      purchaseOrderCsv(group, new Map([["b", 0]])),
      "SKU,Supplier SKU,Product,Quantity,Cost\r\nA,K-JAR,\"Jar, small\",20,1.25\r\n",
    );
    assert.equal(purchaseOrderCsv(group, new Map([["a", 0], ["b", 0]])), null);
  });

  test("csvCell quotes and neutralises formulas", () => {
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
    assert.equal(csvCell("+1"), "'+1");
    assert.equal(csvCell("plain"), "plain");
  });
});
