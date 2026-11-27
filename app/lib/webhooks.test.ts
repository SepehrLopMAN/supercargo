// Run: node --test app/lib/webhooks.test.ts
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { memoryStorage } from "./file-storage.ts";
import { ensureShop, shopData } from "./shop-data.ts";
import { createTestDb } from "./test-db.ts";
import type { TestDb } from "./test-db.ts";
import {
  handleShopWebhook,
  normalizeTopic,
  parseTriggeredAt,
  webhookLogLine,
} from "./webhooks.ts";

let testDb: TestDb;
let counter = 0;
const files = memoryStorage();
const stores = () => ({ db: testDb.db, files });
const PDF_BYTES = new TextEncoder().encode(
  "%PDF-1.7\nsynthetic invoice\n%%EOF",
);

before(async () => {
  testDb = await createTestDb();
});

after(async () => {
  await testDb.close();
});

/** A store with a row in every table the app owns, plus a Shopify session. */
async function seedShop() {
  counter += 1;
  const domain = `webhook-shop-${counter}.myshopify.com`;
  const shop = await ensureShop(testDb.db, domain);
  const data = shopData(
    testDb.db,
    { shopId: shop.id, actor: "user:1" },
    { files },
  );
  const supplier = await data.suppliers.create({ name: "Acme Trading" });
  await data.suppliers.addAlias(supplier.id, "ACME Co.");
  await data.supplierItems.set({
    supplierId: supplier.id,
    inventoryItemId: "gid://shopify/InventoryItem/1001",
  });
  const invoice = await data.invoices.upload({
    purchaseOrderId: "gid://shopify/InventoryPurchaseOrder/1",
    purchaseOrderName: "#PO1",
    fileName: "invoice.pdf",
    bytes: PDF_BYTES,
  });
  await testDb.db.invoiceLine.create({
    data: { shopId: shop.id, invoiceId: invoice.id, position: 0 },
  });
  await data.invoices.decide(invoice.id, {
    flagKey: "invoice:total_does_not_add_up",
    flagValues: "{}",
    decision: "accept",
    note: null,
  });
  await data.orderChecks.record([
    {
      purchaseOrderId: "gid://shopify/InventoryPurchaseOrder/1",
      state: "waiting",
      name: "#PO1",
      supplierName: "Acme Trading",
      date: "2026-01-02",
      totals: { ordered: 10, accepted: 0, rejected: 0, inTransit: 0 },
    },
  ]);
  await testDb.db.session.create({
    data: {
      id: `offline_${domain}`,
      shop: domain,
      state: "state",
      accessToken: "synthetic-token",
    },
  });
  return { domain, shopId: shop.id, data };
}

const filesOf = (shopId: string) =>
  files.keys().filter((key) => key.startsWith(`${shopId}/`));

/**
 * Row counts for a shop in every table that has a `shopId` column, read from the database
 * itself. A table added later is checked automatically, with no change to this test.
 */
async function rowsByTable(shopId: string): Promise<Record<string, number>> {
  const tables = await testDb.db.$queryRawUnsafe<{ name: string }[]>(
    `SELECT m.name FROM sqlite_master m
     JOIN pragma_table_info(m.name) c ON c.name = 'shopId'
     WHERE m.type = 'table' ORDER BY m.name`,
  );
  const counts: Record<string, number> = {};
  for (const { name } of tables) {
    const rows = await testDb.db.$queryRawUnsafe<{ n: bigint }[]>(
      `SELECT COUNT(*) AS n FROM "${name}" WHERE "shopId" = ?`,
      shopId,
    );
    counts[name] = Number(rows[0].n);
  }
  return counts;
}

const sessions = (domain: string) =>
  testDb.db.session.count({ where: { shop: domain } });

describe("handleShopWebhook", () => {
  test("the seed really puts a row in every shop-owned table", async () => {
    const shop = await seedShop();
    const counts = await rowsByTable(shop.shopId);
    assert.deepEqual(Object.keys(counts), [
      "AuditEntry",
      "Invoice",
      "InvoiceDecision",
      "InvoiceLine",
      "PurchaseOrderCheck",
      "Supplier",
      "SupplierAlias",
      "SupplierItem",
    ]);
    for (const [table, count] of Object.entries(counts)) {
      assert.ok(count > 0, `${table} has no seeded row`);
    }
    assert.equal(filesOf(shop.shopId).length, 1);
  });

  for (const topic of ["APP_UNINSTALLED", "SHOP_REDACT"]) {
    test(`${topic} deletes the store's rows in every table, and nothing else`, async () => {
      const gone = await seedShop();
      const kept = await seedShop();
      const keptBefore = await rowsByTable(kept.shopId);
      const keptFiles = filesOf(kept.shopId);

      const outcome = await handleShopWebhook(stores(), topic, gone.domain);

      assert.deepEqual(outcome, {
        action: "shop_data_deleted",
        shopDeleted: true,
        sessionsDeleted: 1,
      });
      for (const [table, count] of Object.entries(
        await rowsByTable(gone.shopId),
      )) {
        assert.equal(count, 0, `${table} still has rows`);
      }
      assert.equal(
        await testDb.db.shop.count({ where: { id: gone.shopId } }),
        0,
      );
      assert.equal(await sessions(gone.domain), 0);
      assert.deepEqual(filesOf(gone.shopId), [], "uploaded files remain");

      assert.deepEqual(await rowsByTable(kept.shopId), keptBefore);
      assert.equal(
        await testDb.db.shop.count({ where: { id: kept.shopId } }),
        1,
      );
      assert.equal(await sessions(kept.domain), 1);
      assert.deepEqual(filesOf(kept.shopId), keptFiles);
    });
  }

  test("keeps the rows when the files can't be deleted, so a retry can finish", async () => {
    const shop = await seedShop();
    const rowsBefore = await rowsByTable(shop.shopId);
    const failing = {
      ...files,
      deleteShop: async () => {
        throw new Error("disk unavailable");
      },
    };
    await assert.rejects(
      handleShopWebhook(
        { db: testDb.db, files: failing },
        "SHOP_REDACT",
        shop.domain,
      ),
      /disk unavailable/,
    );
    assert.deepEqual(await rowsByTable(shop.shopId), rowsBefore);

    const retried = await handleShopWebhook(
      stores(),
      "SHOP_REDACT",
      shop.domain,
    );
    assert.equal(retried.action, "shop_data_deleted");
    assert.deepEqual(filesOf(shop.shopId), []);
  });

  test("is safe to repeat and to receive for a store it never saw", async () => {
    const shop = await seedShop();
    await handleShopWebhook(stores(), "APP_UNINSTALLED", shop.domain);

    const nothingLeft = { action: "nothing_to_delete" };
    assert.deepEqual(
      await handleShopWebhook(stores(), "APP_UNINSTALLED", shop.domain),
      nothingLeft,
    );
    assert.deepEqual(
      await handleShopWebhook(stores(), "SHOP_REDACT", shop.domain),
      nothingLeft,
    );
    assert.deepEqual(
      await handleShopWebhook(
        stores(),
        "shop/redact",
        "never-installed.myshopify.com",
      ),
      nothingLeft,
    );
  });

  test("an uninstall webhook older than the current install is ignored", async () => {
    const shop = await seedShop();
    const rowsBefore = await rowsByTable(shop.shopId);
    const { installedAt } = await testDb.db.shop.findUniqueOrThrow({
      where: { id: shop.shopId },
    });
    const earlier = new Date(installedAt.getTime() - 60_000);
    const later = new Date(installedAt.getTime() + 60_000);

    assert.deepEqual(
      await handleShopWebhook(stores(), "APP_UNINSTALLED", shop.domain, {
        triggeredAt: earlier,
      }),
      { action: "stale_uninstall_ignored" },
    );
    assert.deepEqual(await rowsByTable(shop.shopId), rowsBefore);
    assert.equal(await sessions(shop.domain), 1);
    assert.equal(filesOf(shop.shopId).length, 1);

    // shop/redact is an erasure request: it is carried out whatever its timestamp.
    const other = await seedShop();
    const redacted = await handleShopWebhook(
      stores(),
      "SHOP_REDACT",
      other.domain,
      { triggeredAt: earlier },
    );
    assert.equal(redacted.action, "shop_data_deleted");

    // An uninstall triggered after the install is real.
    const real = await handleShopWebhook(
      stores(),
      "APP_UNINSTALLED",
      shop.domain,
      { triggeredAt: later },
    );
    assert.deepEqual(real, {
      action: "shop_data_deleted",
      shopDeleted: true,
      sessionsDeleted: 1,
    });
  });

  test("a store that reinstalls starts empty", async () => {
    const shop = await seedShop();
    await handleShopWebhook(stores(), "APP_UNINSTALLED", shop.domain);

    const again = await ensureShop(testDb.db, shop.domain);
    assert.notEqual(again.id, shop.shopId);
    const data = shopData(testDb.db, { shopId: again.id, actor: "user:1" });
    assert.deepEqual(await data.suppliers.list(), []);
    assert.deepEqual(await data.audit.list(), []);
  });

  for (const topic of ["CUSTOMERS_DATA_REQUEST", "CUSTOMERS_REDACT"]) {
    test(`${topic} changes nothing: no customer data is stored`, async () => {
      const shop = await seedShop();
      const rowsBefore = await rowsByTable(shop.shopId);

      const outcome = await handleShopWebhook(stores(), topic, shop.domain);

      assert.deepEqual(outcome, { action: "no_customer_data" });
      assert.deepEqual(await rowsByTable(shop.shopId), rowsBefore);
      assert.equal(await sessions(shop.domain), 1);
    });
  }

  test("an unknown topic is ignored and changes nothing", async () => {
    const shop = await seedShop();
    const rowsBefore = await rowsByTable(shop.shopId);
    assert.deepEqual(
      await handleShopWebhook(stores(), "PRODUCTS_UPDATE", shop.domain),
      { action: "ignored" },
    );
    assert.deepEqual(await rowsByTable(shop.shopId), rowsBefore);
  });
});

describe("normalizeTopic and webhookLogLine", () => {
  test("accepts both spellings of a topic", () => {
    assert.equal(normalizeTopic("shop/redact"), "SHOP_REDACT");
    assert.equal(normalizeTopic("SHOP_REDACT"), "SHOP_REDACT");
    assert.equal(
      normalizeTopic(" customers/data_request "),
      "CUSTOMERS_DATA_REQUEST",
    );
  });

  test("parseTriggeredAt reads an ISO timestamp and tolerates junk", () => {
    assert.equal(
      parseTriggeredAt("2026-11-12T10:00:00.123Z")?.toISOString(),
      "2026-11-12T10:00:00.123Z",
    );
    assert.equal(parseTriggeredAt(null), null);
    assert.equal(parseTriggeredAt(""), null);
    assert.equal(parseTriggeredAt("not a date"), null);
  });

  test("logs the webhook id and outcome, never the payload", () => {
    const line = webhookLogLine(
      "customers/redact",
      "log-shop.myshopify.com",
      "b54557e4-bdd9-4b37-8a5f-bf7d70bcd043",
      { action: "no_customer_data" },
    );
    assert.deepEqual(JSON.parse(line), {
      event: "webhook",
      topic: "CUSTOMERS_REDACT",
      shop: "log-shop.myshopify.com",
      webhookId: "b54557e4-bdd9-4b37-8a5f-bf7d70bcd043",
      action: "no_customer_data",
    });
  });
});
