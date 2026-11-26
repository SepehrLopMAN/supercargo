// Run: node --test app/lib/shop-data.order-checks.test.ts
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  ValidationError,
  deleteShopData,
  ensureShop,
  shopData,
} from "./shop-data.ts";
import type { OrderCheckInput, ShopData } from "./shop-data.ts";
import { memoryStorage } from "./file-storage.ts";
import { createTestDb } from "./test-db.ts";
import type { TestDb } from "./test-db.ts";

let testDb: TestDb;
let shopCounter = 0;

async function newShop(): Promise<ShopData & { domain: string }> {
  shopCounter += 1;
  const domain = `order-checks-${shopCounter}.myshopify.com`;
  const shop = await ensureShop(testDb.db, domain);
  return {
    ...shopData(testDb.db, { shopId: shop.id, actor: "user:1" }),
    domain,
  };
}

function check(
  n: number,
  overrides: Partial<OrderCheckInput> = {},
): OrderCheckInput {
  return {
    purchaseOrderId: `gid://shopify/InventoryPurchaseOrder/${n}`,
    state: "waiting",
    name: `#PO${n}`,
    supplierName: "Acme Trading",
    date: "2026-01-02",
    totals: { ordered: 10, accepted: 4, rejected: 1, inTransit: 2 },
    ...overrides,
  };
}

before(async () => {
  testDb = await createTestDb();
});

after(async () => {
  await testDb.close();
});

describe("orderChecks", () => {
  test("records checks, replaces an order's check with its next one, and lists them", async () => {
    const shop = await newShop();
    const first = new Date("2026-03-01T10:00:00Z");
    await shop.orderChecks.record([check(1), check(2)], first);
    const later = new Date("2026-03-02T10:00:00Z");
    await shop.orderChecks.record(
      [
        check(1, {
          state: "settled",
          totals: { ordered: 10, accepted: 10, rejected: 0, inTransit: 0 },
        }),
      ],
      later,
    );
    const rows = await shop.orderChecks.list();
    assert.deepEqual(
      rows.map((row) => [
        row.purchaseOrderId,
        row.state,
        row.accepted,
        row.checkedAt.toISOString(),
      ]),
      [
        [
          "gid://shopify/InventoryPurchaseOrder/2",
          "waiting",
          4,
          first.toISOString(),
        ],
        [
          "gid://shopify/InventoryPurchaseOrder/1",
          "settled",
          10,
          later.toISOString(),
        ],
      ],
    );
  });

  test("two loads recording the same new order at once keep one row", async () => {
    const shop = await newShop();
    await Promise.all([
      shop.orderChecks.record([check(1)]),
      shop.orderChecks.record([check(1, { state: "settled" })]),
    ]);
    assert.equal((await shop.orderChecks.list()).length, 1);
  });

  test("forgets the given orders only", async () => {
    const shop = await newShop();
    await shop.orderChecks.record([check(1), check(2), check(3)]);
    const count = await shop.orderChecks.forget([
      "gid://shopify/InventoryPurchaseOrder/1",
      "gid://shopify/InventoryPurchaseOrder/3",
    ]);
    assert.equal(count, 2);
    assert.deepEqual(
      (await shop.orderChecks.list()).map((row) => row.name),
      ["#PO2"],
    );
    assert.equal(await shop.orderChecks.forget([]), 0);
  });

  test("refuses an invalid check and writes nothing", async () => {
    const shop = await newShop();
    const invalid: OrderCheckInput[] = [
      check(1, { purchaseOrderId: "gid://shopify/Product/1" }),
      check(1, { state: "open" as OrderCheckInput["state"] }),
      check(1, { name: "  " }),
      check(1, { date: "02/01/2026" }),
      check(1, {
        totals: { ordered: -1, accepted: 0, rejected: 0, inTransit: 0 },
      }),
      check(1, {
        totals: { ordered: 1.5, accepted: 0, rejected: 0, inTransit: 0 },
      }),
    ];
    for (const entry of invalid) {
      await assert.rejects(
        shop.orderChecks.record([check(2), entry]),
        ValidationError,
      );
    }
    await assert.rejects(
      shop.orderChecks.record(
        Array.from({ length: 101 }, (_, i) => check(i + 1)),
      ),
      ValidationError,
    );
    assert.deepEqual(await shop.orderChecks.list(), []);
  });

  test("one shop can't read or forget another shop's checks, and the same order can be in both", async () => {
    const a = await newShop();
    const b = await newShop();
    await a.orderChecks.record([check(1)]);
    await b.orderChecks.record([check(1, { name: "#PO1-b" })]);
    assert.equal(
      await b.orderChecks.forget(["gid://shopify/InventoryPurchaseOrder/1"]),
      1,
    );
    assert.deepEqual(
      (await a.orderChecks.list()).map((row) => row.name),
      ["#PO1"],
    );
    assert.deepEqual(await b.orderChecks.list(), []);
  });

  test("deleting a shop's data removes its checks", async () => {
    const shop = await newShop();
    await shop.orderChecks.record([check(1)]);
    await deleteShopData(testDb.db, memoryStorage(), shop.domain);
    assert.equal(
      await testDb.db.purchaseOrderCheck.count({
        where: { shopId: shop.shopId },
      }),
      0,
    );
  });
});
