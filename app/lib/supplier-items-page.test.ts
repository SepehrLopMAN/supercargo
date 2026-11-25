// Run: node --test app/lib/supplier-items-page.test.ts
// All names, SKUs and orders here are made up.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { NotFoundError, ensureShop, shopData } from "./shop-data.ts";
import type { ShopData } from "./shop-data.ts";
import {
  ShopifyAccessError,
  ShopifyLimitError,
  ShopifyThrottledError,
} from "./shopify/client.ts";
import type { StockItem } from "./shopify/inventory.ts";
import type {
  PurchaseOrder,
  PurchaseOrderLine,
} from "./shopify/purchase-orders.ts";
import {
  ITEMS_PER_PAGE,
  LINKED_ELSEWHERE_SHOWN,
  itemKey,
  loadSupplierItemsPage,
  moveSupplierItemFromForm,
  saveSupplierItemsFromForm,
} from "./supplier-items-page.ts";
import type { ItemLink, SupplierItemSources } from "./supplier-items-page.ts";
import type { SavedSupplier } from "./suppliers-page.ts";
import { createTestDb } from "./test-db.ts";
import type { TestDb } from "./test-db.ts";

const gid = (n: number) => `gid://shopify/InventoryItem/${n}`;

function saved(
  id: string,
  name: string,
  overrides: Partial<SavedSupplier> = {},
): SavedSupplier {
  return {
    id,
    name,
    email: null,
    leadTimeDays: null,
    aliases: [{ name: name.toLowerCase() }],
    ...overrides,
  };
}

function stock(
  n: number,
  productTitle: string,
  vendor: string,
  overrides: Partial<StockItem> = {},
): StockItem {
  return {
    inventoryItemId: gid(n),
    productTitle,
    variantTitle: null,
    sku: `SKU-${n}`,
    vendor,
    ...overrides,
  };
}

function line(
  n: number,
  title: string,
  overrides: Partial<PurchaseOrderLine> = {},
): PurchaseOrderLine {
  return {
    id: `gid://shopify/InventoryPurchaseOrderLineItem/${n}`,
    title,
    variantTitle: null,
    supplierSku: null,
    inventoryItemId: gid(n),
    sku: null,
    quantity: 10,
    unitCost: null,
    ...overrides,
  };
}

function order(
  n: number,
  supplierName: string | null,
  lines: PurchaseOrderLine[],
  createdAt = `2026-10-${String(n).padStart(2, "0")}T09:00:00Z`,
): PurchaseOrder {
  return {
    id: `gid://shopify/InventoryPurchaseOrder/${n}`,
    name: `#PO${n}`,
    status: "ORDERED",
    currency: "USD",
    supplierName,
    createdAt,
    orderedAt: createdAt,
    lines,
  };
}

function link(
  n: number,
  supplierId: string,
  overrides: Partial<ItemLink> = {},
): ItemLink {
  return {
    inventoryItemId: gid(n),
    supplierId,
    supplierSku: null,
    packSize: 1,
    leadTimeOverrideDays: null,
    ...overrides,
  };
}

/** Sources over fixed lists. The link lookups filter `links` the way the data layer does. */
function sources(
  given: {
    suppliers?: SavedSupplier[];
    vendors?: string[];
    shopName?: string | null;
    orders?: PurchaseOrder[];
    variants?: StockItem[];
    names?: StockItem[];
    links?: ItemLink[];
  } = {},
  overrides: Partial<SupplierItemSources> = {},
): SupplierItemSources & { searched: string[][]; named: string[][] } {
  const searched: string[][] = [];
  const named: string[][] = [];
  const links = given.links ?? [];
  return {
    searched,
    named,
    listSuppliers: async () => given.suppliers ?? [saved("s1", "Acme Trading")],
    listVendors: async () => given.vendors ?? [],
    getShopName: async () => given.shopName ?? null,
    listOrders: async () => given.orders ?? [],
    getOrders: async (ids) =>
      (given.orders ?? []).filter((order) => ids.includes(order.id)),
    listVariantsByVendor: async (vendors) => {
      searched.push(vendors);
      return given.variants ?? [];
    },
    getItemNames: async (ids) => {
      named.push(ids);
      return new Map(
        (given.names ?? []).map((item) => [item.inventoryItemId, item]),
      );
    },
    listLinksForSupplier: async (supplierId) =>
      links.filter((entry) => entry.supplierId === supplierId),
    listLinksForItems: async (ids) =>
      links.filter((entry) => ids.includes(entry.inventoryItemId)),
    ...overrides,
  };
}

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      data.append(key, entry);
    }
  }
  return data;
}

describe("loadSupplierItemsPage", () => {
  test("an unknown supplier gives null and reads nothing from Shopify", async () => {
    let reads = 0;
    const count = async () => {
      reads += 1;
      return [];
    };
    const page = await loadSupplierItemsPage(
      sources({}, { listVendors: count, listOrders: count }),
      "missing",
      1,
    );
    assert.equal(page, null);
    assert.equal(reads, 0);
  });

  test("a supplier Shopify does not mention has no items and searches for none", async () => {
    const given = sources({ vendors: ["Borealis Paper"] });
    const page = await loadSupplierItemsPage(given, "s1", 1);
    assert.deepEqual(page, {
      supplier: { id: "s1", name: "Acme Trading", leadTimeDays: null },
      rows: [],
      page: 1,
      pageCount: 1,
      totalItems: 0,
      savedItems: 0,
      linkedElsewhere: [],
      linkedElsewhereTotal: 0,
      shopifyProblem: null,
    });
    assert.deepEqual(given.searched, []);
    assert.deepEqual(given.named, []);
  });

  test("lists the variants of products whose vendor is one of the supplier's spellings", async () => {
    const given = sources({
      suppliers: [
        saved("s1", "Acme Trading", { leadTimeDays: 14 }),
        saved("s2", "Borealis Paper"),
      ],
      vendors: ["Acme Trading", "ACME Trading Ltd", "Borealis Paper"],
      variants: [
        stock(2, "Mug", "Acme Trading", { variantTitle: "Blue" }),
        stock(1, "Apron", "ACME Trading Ltd", { sku: null }),
        // Shopify's search is looser than the name comparison: not this supplier's.
        stock(3, "Notebook", "Acme Trading Post"),
      ],
    });
    const page = await loadSupplierItemsPage(given, "s1", 1);
    assert.ok(page);
    // Only this supplier's vendor spellings are searched for.
    assert.deepEqual(given.searched, [["Acme Trading", "ACME Trading Ltd"]]);
    assert.deepEqual(page.supplier, {
      id: "s1",
      name: "Acme Trading",
      leadTimeDays: 14,
    });
    assert.deepEqual(page.rows, [
      {
        key: "1",
        name: "Apron",
        sku: null,
        skuOnOrders: null,
        sources: ["vendor"],
        saved: false,
        values: { packSize: "1", supplierSku: "", leadTimeDays: "" },
      },
      {
        key: "2",
        name: "Mug · Blue",
        sku: "SKU-2",
        skuOnOrders: null,
        sources: ["vendor"],
        saved: false,
        values: { packSize: "1", supplierSku: "", leadTimeDays: "" },
      },
    ]);
    assert.equal(page.totalItems, 2);
    assert.equal(page.savedItems, 0);
  });

  test("reads the lines of the supplier's own purchase orders only", async () => {
    const asked: string[][] = [];
    const orders = [
      order(1, "Acme Trading", [line(1, "Mug")]),
      order(2, "Borealis", [line(2, "Teapot")]),
      order(3, null, [line(3, "Cup")]),
    ];
    const page = await loadSupplierItemsPage(
      sources(
        { orders },
        {
          getOrders: async (ids) => {
            asked.push(ids);
            return orders.filter((entry) => ids.includes(entry.id));
          },
        },
      ),
      "s1",
      1,
    );
    assert.ok(page);
    assert.deepEqual(asked, [["gid://shopify/InventoryPurchaseOrder/1"]]);
    assert.deepEqual(
      page.rows.map((row) => row.name),
      ["Mug"],
    );

    // A failure there is shown like any other Shopify failure.
    const failed = await loadSupplierItemsPage(
      sources(
        { orders },
        {
          getOrders: async () => {
            throw new ShopifyLimitError("too many");
          },
        },
      ),
      "s1",
      1,
    );
    assert.equal(failed?.shopifyProblem, "limit");
  });

  test("lists the lines of the supplier's purchase orders, with the newest supplier SKU", async () => {
    const page = await loadSupplierItemsPage(
      sources({
        vendors: ["Acme Trading"],
        variants: [stock(1, "Mug (new name)", "Acme Trading")],
        orders: [
          order(1, "ACME Trading Ltd", [
            line(1, "Mug", { supplierSku: "OLD-1" }),
            line(2, "Teapot", { variantTitle: "Large", supplierSku: " TP-2 " }),
            // A deleted product names no item.
            line(3, "Gone", { inventoryItemId: null }),
          ]),
          order(2, "Acme Trading", [line(1, "Mug", { supplierSku: "NEW-1" })]),
          // No supplier SKU on the newest order: the older one stays.
          order(3, "Acme Trading", [line(1, "Mug")]),
          order(4, "Borealis Paper", [line(9, "Envelope")]),
          order(5, null, [line(8, "Unknown")]),
        ],
      }),
      "s1",
      1,
    );
    assert.ok(page);
    assert.deepEqual(page.rows, [
      {
        key: "1",
        // The product's current name, not the one on the order.
        name: "Mug (new name)",
        sku: "SKU-1",
        skuOnOrders: "NEW-1",
        sources: ["vendor", "purchase_order"],
        saved: false,
        // The order's SKU is a hint, never a value in the field.
        values: { packSize: "1", supplierSku: "", leadTimeDays: "" },
      },
      {
        key: "2",
        name: "Teapot · Large",
        sku: null,
        skuOnOrders: "TP-2",
        sources: ["purchase_order"],
        saved: false,
        values: { packSize: "1", supplierSku: "", leadTimeDays: "" },
      },
    ]);
  });

  test("gives an item found only on purchase orders the SKU of the line's inventory item", async () => {
    const page = await loadSupplierItemsPage(
      sources({
        orders: [
          order(1, "Acme Trading", [line(2, "Twine", { sku: "TW-2" })]),
          // A later line without a SKU does not erase it.
          order(2, "Acme Trading", [line(2, "Twine")]),
        ],
      }),
      "s1",
      1,
    );
    assert.ok(page);
    assert.deepEqual(
      page.rows.map((row) => [row.key, row.sku, row.sources]),
      [["2", "TW-2", ["purchase_order"]]],
    );
  });

  test("does not offer the item's own SKU as the supplier's", async () => {
    const page = await loadSupplierItemsPage(
      sources({
        vendors: ["Acme Trading"],
        // stock(1) has SKU-1.
        variants: [stock(1, "Mug", "Acme Trading")],
        orders: [
          order(1, "Acme Trading", [
            line(1, "Mug", { supplierSku: "AC-1" }),
            line(2, "Twine", { sku: "TW-2", supplierSku: "TW-2" }),
            line(3, "Jar", { sku: "JAR-3", supplierSku: "ACME-JAR" }),
          ]),
          // Shopify copied the item's own SKU onto the newer lines: compared trimmed and
          // ignoring case, so the older supplier SKU stays the hint.
          order(2, "Acme Trading", [
            line(1, "Mug", { sku: "SKU-1", supplierSku: " sku-1 " }),
            line(3, "Jar", { sku: "JAR-3", supplierSku: "JAR-3" }),
          ]),
        ],
      }),
      "s1",
      1,
    );
    assert.ok(page);
    assert.deepEqual(
      page.rows.map((row) => [row.key, row.sku, row.skuOnOrders]),
      [
        ["3", "JAR-3", "ACME-JAR"],
        ["1", "SKU-1", "AC-1"],
        ["2", "TW-2", null],
      ],
    );
  });

  test("shows saved values, and keeps a saved item Shopify no longer ties to the supplier", async () => {
    const given = sources({
      vendors: ["Acme Trading"],
      variants: [stock(1, "Mug", "Acme Trading")],
      orders: [
        order(1, "Acme Trading", [line(1, "Mug", { supplierSku: "PO-1" })]),
      ],
      names: [stock(7, "Kettle", "Someone Else", { variantTitle: "Red" })],
      links: [
        link(1, "s1", {
          packSize: 12,
          supplierSku: "AC-1",
          leadTimeOverrideDays: 0,
        }),
        link(7, "s1", { packSize: 6 }),
        link(8, "s1"),
      ],
    });
    const page = await loadSupplierItemsPage(given, "s1", 1);
    assert.ok(page);
    assert.deepEqual(given.named, [[gid(7), gid(8)]]);
    assert.deepEqual(page.rows, [
      {
        key: "8",
        name: "Item 8 (no longer in Shopify)",
        sku: null,
        skuOnOrders: null,
        sources: [],
        saved: true,
        values: { packSize: "1", supplierSku: "", leadTimeDays: "" },
      },
      {
        key: "7",
        name: "Kettle · Red",
        sku: "SKU-7",
        skuOnOrders: null,
        sources: [],
        saved: true,
        values: { packSize: "6", supplierSku: "", leadTimeDays: "" },
      },
      {
        key: "1",
        name: "Mug",
        sku: "SKU-1",
        skuOnOrders: "PO-1",
        sources: ["vendor", "purchase_order"],
        saved: true,
        // The saved SKU, not the one on the order; a lead time of 0 is a value.
        values: { packSize: "12", supplierSku: "AC-1", leadTimeDays: "0" },
      },
    ]);
    assert.equal(page.savedItems, 3);
  });

  test("an item saved for another supplier is listed apart, not as a row", async () => {
    const page = await loadSupplierItemsPage(
      sources({
        suppliers: [saved("s1", "Acme Trading"), saved("s2", "Borealis Paper")],
        vendors: ["Acme Trading"],
        variants: [
          stock(1, "Mug", "Acme Trading"),
          stock(2, "Apron", "Acme Trading"),
        ],
        links: [link(1, "s2", { packSize: 4 }), link(5, "s2")],
      }),
      "s1",
      1,
    );
    assert.ok(page);
    assert.deepEqual(
      page.rows.map((row) => row.name),
      ["Apron"],
    );
    assert.deepEqual(page.linkedElsewhere, [
      {
        key: "1",
        name: "Mug",
        sku: "SKU-1",
        supplier: { id: "s2", name: "Borealis Paper" },
      },
    ]);
    assert.equal(page.linkedElsewhereTotal, 1);
    assert.equal(page.totalItems, 1);
  });

  test("the store's own name on a product is not the supplier's vendor name", async () => {
    const given = sources({
      suppliers: [saved("s1", "Maple Street Goods Ltd")],
      vendors: ["Maple Street Goods"],
      shopName: "Maple Street Goods",
      variants: [stock(1, "Gift Tag Set", "Maple Street Goods")],
    });
    const page = await loadSupplierItemsPage(given, "s1", 1);
    assert.ok(page);
    assert.deepEqual(page.rows, []);
    assert.deepEqual(given.searched, []);
  });

  test("a spelling that could be two suppliers belongs to neither", async () => {
    const given = sources({
      suppliers: [
        saved("s1", "Alder Goods Ltd"),
        saved("s2", "Alder Goods Inc"),
      ],
      vendors: ["Alder Goods"],
      variants: [stock(1, "Jar", "Alder Goods")],
    });
    const page = await loadSupplierItemsPage(given, "s1", 1);
    assert.ok(page);
    assert.deepEqual(page.rows, []);
    assert.deepEqual(given.searched, []);
  });

  test("sorts by name and splits into pages; a page out of range is clamped", async () => {
    const variants = Array.from({ length: ITEMS_PER_PAGE + 5 }, (_, index) =>
      stock(
        index + 1,
        `Item ${String(index + 1).padStart(3, "0")}`,
        "Acme Trading",
      ),
    ).reverse();
    const given = () =>
      sources({
        vendors: ["Acme Trading"],
        variants,
        links: [link(ITEMS_PER_PAGE + 2, "s1", { packSize: 3 })],
      });

    const first = await loadSupplierItemsPage(given(), "s1", 1);
    assert.ok(first);
    assert.equal(first.rows.length, ITEMS_PER_PAGE);
    assert.equal(first.rows[0].name, "Item 001");
    assert.equal(first.pageCount, 2);
    assert.equal(first.totalItems, ITEMS_PER_PAGE + 5);
    // Counted over every page, not only the one shown.
    assert.equal(first.savedItems, 1);

    const second = await loadSupplierItemsPage(given(), "s1", 2);
    assert.ok(second);
    assert.equal(second.rows.length, 5);
    assert.equal(second.page, 2);

    for (const requested of [99, 0, -1, Number.NaN]) {
      const page = await loadSupplierItemsPage(given(), "s1", requested);
      assert.ok(page);
      assert.equal(page.page, requested === 99 ? 2 : 1, String(requested));
    }
  });

  test("items linked elsewhere are capped, with the full count", async () => {
    const total = LINKED_ELSEWHERE_SHOWN + 3;
    const page = await loadSupplierItemsPage(
      sources({
        suppliers: [saved("s1", "Acme Trading"), saved("s2", "Borealis Paper")],
        vendors: ["Acme Trading"],
        variants: Array.from({ length: total }, (_, index) =>
          stock(index + 1, `Item ${index + 1}`, "Acme Trading"),
        ),
        links: Array.from({ length: total }, (_, index) =>
          link(index + 1, "s2"),
        ),
      }),
      "s1",
      1,
    );
    assert.ok(page);
    assert.equal(page.linkedElsewhere.length, LINKED_ELSEWHERE_SHOWN);
    assert.equal(page.linkedElsewhereTotal, total);
  });

  test("a failed Shopify read keeps what could be read and is reported", async () => {
    const reports: string[] = [];
    const reportFailure = (what: string) => {
      reports.push(what);
    };
    const base = {
      vendors: ["Acme Trading"],
      variants: [stock(1, "Mug", "Acme Trading")],
      orders: [order(1, "Acme Trading", [line(2, "Teapot")])],
      names: [stock(7, "Kettle", "Someone Else")],
      links: [link(7, "s1", { packSize: 6 })],
    };

    const noOrders = await loadSupplierItemsPage(
      sources(base, {
        listOrders: async () => {
          throw new ShopifyLimitError("too many");
        },
        reportFailure,
      }),
      "s1",
      1,
    );
    assert.ok(noOrders);
    assert.equal(noOrders.shopifyProblem, "limit");
    assert.deepEqual(
      noOrders.rows.map((row) => row.name),
      ["Kettle", "Mug"],
    );

    const noVariants = await loadSupplierItemsPage(
      sources(base, {
        listVariantsByVendor: async () => {
          throw new ShopifyThrottledError(4);
        },
        reportFailure,
      }),
      "s1",
      1,
    );
    assert.ok(noVariants);
    assert.equal(noVariants.shopifyProblem, "throttled");
    assert.deepEqual(
      noVariants.rows.map((row) => row.name),
      ["Kettle", "Teapot"],
    );

    const noNames = await loadSupplierItemsPage(
      sources(base, {
        getItemNames: async () => {
          throw new ShopifyAccessError("denied");
        },
        reportFailure,
      }),
      "s1",
      1,
    );
    assert.ok(noNames);
    assert.equal(noNames.shopifyProblem, "access");
    // The saved item is still there, under a name that does not claim it was deleted.
    assert.deepEqual(
      noNames.rows.map((row) => [row.name, row.saved]),
      [
        ["Item 7", true],
        ["Mug", false],
        ["Teapot", false],
      ],
    );

    // Without the store's name the list may hold the store's own products: say so.
    const noShopName = await loadSupplierItemsPage(
      sources(base, {
        getShopName: async () => {
          throw new ShopifyAccessError("denied");
        },
        reportFailure,
      }),
      "s1",
      1,
    );
    assert.ok(noShopName);
    assert.equal(noShopName.shopifyProblem, "access");
    assert.equal(noShopName.rows.length, 3);

    assert.deepEqual(reports, [
      "purchase orders",
      "variants by vendor",
      "inventory item names",
      "shop name",
    ]);
  });

  test("other errors are not swallowed", async () => {
    await assert.rejects(
      loadSupplierItemsPage(
        sources(
          {},
          {
            listOrders: async () => {
              throw new TypeError("bug");
            },
          },
        ),
        "s1",
        1,
      ),
      TypeError,
    );
  });
});

describe("itemKey", () => {
  test("is the number at the end of the ID", () => {
    assert.equal(itemKey("gid://shopify/InventoryItem/1001"), "1001");
  });
});

describe("supplier item forms", () => {
  let testDb: TestDb;
  let shopCounter = 0;

  async function newShop(): Promise<ShopData> {
    shopCounter += 1;
    const shop = await ensureShop(
      testDb.db,
      `items-shop-${shopCounter}.myshopify.com`,
    );
    return shopData(testDb.db, { shopId: shop.id, actor: "user:1" });
  }

  before(async () => {
    testDb = await createTestDb();
  });

  after(async () => {
    await testDb.close();
  });

  test("saves the rows that say something and skips untouched ones", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const result = await saveSupplierItemsFromForm(
      data,
      acme.id,
      form({
        item: ["1", "2", "3", "4"],
        "packSize:1": "12",
        "supplierSku:1": " AC-1 ",
        "leadTimeDays:1": "21",
        // Only a SKU: the pack size falls back to 1.
        "packSize:2": "",
        "supplierSku:2": "AC-2",
        "leadTimeDays:2": "",
        // Defaults only: says nothing about the item.
        "packSize:3": "1",
        "supplierSku:3": "",
        "leadTimeDays:3": "",
        // A lead time of 0 is a value.
        "packSize:4": "1",
        "leadTimeDays:4": "0",
      }),
    );
    assert.deepEqual(result, { ok: true, saved: 3 });

    const links = await data.supplierItems.listForSupplier(acme.id);
    assert.deepEqual(
      links.map((entry) => [
        itemKey(entry.inventoryItemId),
        entry.packSize,
        entry.supplierSku,
        entry.leadTimeOverrideDays,
      ]),
      [
        ["1", 12, "AC-1", 21],
        ["2", 1, "AC-2", null],
        ["4", 1, null, 0],
      ],
    );
    const audits = await data.audit.list({ entityType: "SupplierItem" });
    assert.equal(audits.length, 3);
    assert.ok(audits.every((entry) => entry.action === "supplierItem.create"));
  });

  test("saving again changes only what changed; clearing fields resets a saved row", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const first = form({
      item: ["1", "2"],
      "packSize:1": "12",
      "supplierSku:1": "AC-1",
      "leadTimeDays:1": "21",
      "packSize:2": "6",
    });
    await saveSupplierItemsFromForm(data, acme.id, first);
    assert.deepEqual(await saveSupplierItemsFromForm(data, acme.id, first), {
      ok: true,
      saved: 0,
    });

    const second = await saveSupplierItemsFromForm(
      data,
      acme.id,
      form({
        item: ["1", "2"],
        "packSize:1": "",
        "supplierSku:1": "",
        "leadTimeDays:1": "",
        "packSize:2": "6",
      }),
    );
    assert.deepEqual(second, { ok: true, saved: 1 });
    // A saved row stays saved with the defaults; it is not deleted.
    const reset = await data.supplierItems.getByInventoryItem(
      "gid://shopify/InventoryItem/1",
    );
    assert.equal(reset?.packSize, 1);
    assert.equal(reset?.supplierSku, null);
    assert.equal(reset?.leadTimeOverrideDays, null);
    const audits = await data.audit.list({ entityType: "SupplierItem" });
    assert.deepEqual(audits.map((entry) => entry.action).sort(), [
      "supplierItem.create",
      "supplierItem.create",
      "supplierItem.update",
    ]);
  });

  test("one invalid row rejects the whole form and writes nothing", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const result = await saveSupplierItemsFromForm(
      data,
      acme.id,
      form({
        item: ["1", "2", "3", "4"],
        "packSize:1": "12",
        "packSize:2": "0",
        "leadTimeDays:2": "-3",
        "packSize:3": "1.5",
        "supplierSku:3": "x".repeat(256),
        "packSize:4": "six",
        "leadTimeDays:4": "3651",
      }),
    );
    assert.equal(result.ok, false);
    assert.ok(!result.ok);
    assert.equal(result.saved, 0);
    assert.equal(result.formError, null);
    assert.deepEqual(Object.keys(result.errors), ["2", "3", "4"]);
    assert.deepEqual(result.errors["2"], {
      packSize: "Enter a whole number of 1 or more",
      leadTimeDays: "Enter a whole number of days, or leave this empty",
    });
    assert.ok(result.errors["3"].packSize);
    assert.equal(result.errors["3"].supplierSku, "The SKU is too long");
    assert.ok(result.errors["4"].packSize);
    assert.ok(result.errors["4"].leadTimeDays);
    // What was typed comes back for every row, valid or not.
    assert.equal(result.values["1"].packSize, "12");
    assert.equal(result.values["4"].packSize, "six");
    assert.deepEqual(await data.supplierItems.listForSupplier(acme.id), []);
    assert.deepEqual(await data.audit.list({ entityType: "SupplierItem" }), []);
  });

  test("a pack size or lead time beyond the limits is rejected", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    for (const [field, value] of [
      ["packSize:1", "1000001"],
      ["packSize:1", "9999999999"],
      ["leadTimeDays:1", "3651"],
    ]) {
      const result = await saveSupplierItemsFromForm(
        data,
        acme.id,
        form({ item: "1", [field]: value }),
      );
      assert.equal(result.ok, false, `${field}=${value}`);
    }
    const atLimit = await saveSupplierItemsFromForm(
      data,
      acme.id,
      form({ item: "1", "packSize:1": "1000000", "leadTimeDays:1": "3650" }),
    );
    assert.deepEqual(atLimit, { ok: true, saved: 1 });
  });

  test("an item saved for another supplier is not moved by a save", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const borealis = await data.suppliers.create({ name: "Borealis Paper" });
    await data.supplierItems.set({
      supplierId: borealis.id,
      inventoryItemId: "gid://shopify/InventoryItem/1",
      packSize: 4,
    });

    const result = await saveSupplierItemsFromForm(
      data,
      acme.id,
      form({
        item: ["1", "2"],
        "packSize:1": "12",
        "packSize:2": "6",
      }),
    );
    assert.ok(!result.ok);
    assert.deepEqual(result.errors, {
      "1": { row: "This item is linked to another supplier" },
    });
    // The other row was valid and is saved; the count says so.
    assert.equal(result.saved, 1);
    const kept = await data.supplierItems.getByInventoryItem(
      "gid://shopify/InventoryItem/1",
    );
    assert.equal(kept?.supplierId, borealis.id);
    assert.equal(kept?.packSize, 4);
  });

  test("rejects a form that is not this page's", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    for (const item of ["gid://shopify/InventoryItem/1", "1; DROP", "", "-1"]) {
      const result = await saveSupplierItemsFromForm(
        data,
        acme.id,
        form({ item, [`packSize:${item}`]: "12" }),
      );
      assert.ok(!result.ok, item);
      assert.equal(
        result.formError,
        "This form could not be read. Reload the page.",
      );
    }
    const tooMany = await saveSupplierItemsFromForm(
      data,
      acme.id,
      form({
        item: Array.from({ length: 201 }, (_, index) => String(index + 1)),
      }),
    );
    assert.ok(!tooMany.ok);
    assert.equal(tooMany.formError, "Too many items in one request");

    // No rows at all is not an error: there was nothing to save.
    assert.deepEqual(await saveSupplierItemsFromForm(data, acme.id, form({})), {
      ok: true,
      saved: 0,
    });
    assert.deepEqual(await data.supplierItems.listForSupplier(acme.id), []);
  });

  test("a supplier of another shop, or none, is not found", async () => {
    const data = await newShop();
    const other = await newShop();
    const foreign = await other.suppliers.create({ name: "Acme Trading" });
    const fields = { item: "1", "packSize:1": "12" };
    await assert.rejects(
      saveSupplierItemsFromForm(data, foreign.id, form(fields)),
      NotFoundError,
    );
    await assert.rejects(
      saveSupplierItemsFromForm(data, "missing", form(fields)),
      NotFoundError,
    );
    await assert.rejects(
      moveSupplierItemFromForm(data, foreign.id, form({ item: "1" })),
      NotFoundError,
    );
    assert.deepEqual(await other.supplierItems.listForSupplier(foreign.id), []);
  });

  test("move takes an item from another supplier and keeps its values", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const borealis = await data.suppliers.create({ name: "Borealis Paper" });
    await data.supplierItems.set({
      supplierId: borealis.id,
      inventoryItemId: "gid://shopify/InventoryItem/1",
      packSize: 4,
      supplierSku: "BP-1",
      leadTimeOverrideDays: 9,
    });

    assert.deepEqual(
      await moveSupplierItemFromForm(data, acme.id, form({ item: "1" })),
      { ok: true },
    );
    const moved = await data.supplierItems.getByInventoryItem(
      "gid://shopify/InventoryItem/1",
    );
    assert.equal(moved?.supplierId, acme.id);
    assert.equal(moved?.packSize, 4);
    assert.equal(moved?.supplierSku, "BP-1");
    assert.equal(moved?.leadTimeOverrideDays, 9);

    for (const item of ["", "abc", "gid://shopify/InventoryItem/1"]) {
      assert.deepEqual(
        await moveSupplierItemFromForm(data, acme.id, form({ item })),
        { ok: false, error: "Choose an item to move" },
      );
    }
    // An item nobody saved has nothing to move.
    assert.deepEqual(
      await moveSupplierItemFromForm(data, acme.id, form({ item: "2" })),
      { ok: false, error: "This item is not saved for a supplier" },
    );
    assert.equal(
      await data.supplierItems.getByInventoryItem(
        "gid://shopify/InventoryItem/2",
      ),
      null,
    );
  });
});
