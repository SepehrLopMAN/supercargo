// Run: node --test app/lib/shop-data.test.ts
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  ensureShop,
  normalizeSupplierName,
  shopData,
} from "./shop-data.ts";
import type { ShopData } from "./shop-data.ts";
import { createTestDb } from "./test-db.ts";
import type { TestDb } from "./test-db.ts";

const ITEM_1 = "gid://shopify/InventoryItem/1001";
const ITEM_2 = "gid://shopify/InventoryItem/1002";

let testDb: TestDb;
let shopCounter = 0;

/** A fresh shop per test, so tests never depend on each other's rows. */
async function newShop(actor = "user:1"): Promise<ShopData> {
  shopCounter += 1;
  const shop = await ensureShop(
    testDb.db,
    `test-shop-${shopCounter}.myshopify.com`,
  );
  return shopData(testDb.db, { shopId: shop.id, actor });
}

before(async () => {
  testDb = await createTestDb();
});

after(async () => {
  await testDb.close();
});

describe("ensureShop", () => {
  test("creates the shop once and returns the same row afterwards", async () => {
    const first = await ensureShop(testDb.db, "Ensure-Once.myshopify.com");
    const second = await ensureShop(testDb.db, "ensure-once.myshopify.com");
    assert.equal(first.domain, "ensure-once.myshopify.com");
    assert.equal(second.id, first.id);
    assert.equal(
      await testDb.db.shop.count({ where: { domain: first.domain } }),
      1,
    );
  });

  test("concurrent first requests create a single row", async () => {
    const rows = await Promise.all(
      Array.from({ length: 5 }, () =>
        ensureShop(testDb.db, "ensure-race.myshopify.com"),
      ),
    );
    assert.equal(new Set(rows.map((row) => row.id)).size, 1);
  });

  test("rejects anything that is not a host name", async () => {
    for (const domain of [
      "",
      "evil.com/x.myshopify.com",
      "a b.myshopify.com",
      "https://x.myshopify.com",
      "-x.myshopify.com",
      `${"a".repeat(260)}.myshopify.com`,
    ]) {
      await assert.rejects(
        ensureShop(testDb.db, domain),
        ValidationError,
        domain,
      );
    }
  });
});

describe("shopData", () => {
  test("refuses to work without a shop or an actor", () => {
    assert.throws(
      () => shopData(testDb.db, { shopId: "", actor: "user:1" }),
      ValidationError,
    );
    assert.throws(
      () => shopData(testDb.db, { shopId: "shop", actor: "" }),
      ValidationError,
    );
  });
});

describe("suppliers", () => {
  test("create stores cleaned values and list returns them by name", async () => {
    const data = await newShop();
    await data.suppliers.create({
      name: "  Zeta   Ceramics ",
      email: " orders@zeta.example ",
    });
    await data.suppliers.create({ name: "Acme Trading", leadTimeDays: 14 });
    await data.suppliers.create({ name: "Çınar Tekstil" });

    const list = await data.suppliers.list();
    assert.deepEqual(
      list.map((s) => [s.name, s.email, s.leadTimeDays]),
      [
        ["Acme Trading", null, 14],
        ["Çınar Tekstil", null, null],
        ["Zeta Ceramics", "orders@zeta.example", null],
      ],
    );
    assert.deepEqual(
      (await data.suppliers.listWithAliases()).map((s) => s.name),
      ["Acme Trading", "Çınar Tekstil", "Zeta Ceramics"],
    );
  });

  test("create saves extra spellings as aliases and audits them", async () => {
    const data = await newShop();
    const supplier = await data.suppliers.create({
      name: "Acme Trading",
      aliases: ["ACME Trading Ltd", " acme  trading ", "Acme UK", "acme uk"],
    });

    const [listed] = await data.suppliers.listWithAliases();
    assert.equal(listed.id, supplier.id);
    assert.deepEqual(
      listed.aliases.map((alias) => alias.name),
      ["acme trading", "acme trading ltd", "acme uk"],
    );
    assert.equal((await data.suppliers.findByName("Acme UK"))?.id, supplier.id);

    const [entry] = await data.audit.list({ entityId: supplier.id });
    assert.deepEqual(entry.after, {
      name: "Acme Trading",
      email: null,
      leadTimeDays: null,
      aliases: ["acme trading ltd", "acme uk"],
    });
  });

  test("create fails as a whole when a spelling belongs to another supplier", async () => {
    const data = await newShop();
    await data.suppliers.create({ name: "Acme Trading" });
    await assert.rejects(
      data.suppliers.create({ name: "Acme UK", aliases: ["acme trading"] }),
      ConflictError,
    );
    await assert.rejects(
      data.suppliers.create({ name: "Cedar", aliases: ["  "] }),
      ValidationError,
    );
    assert.deepEqual(
      (await data.suppliers.list()).map((s) => s.name),
      ["Acme Trading"],
    );
    assert.equal(await data.suppliers.findByName("Acme UK"), null);
  });

  test("addAliases saves new spellings once and audits only what it added", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    await data.suppliers.addAliases(acme.id, ["Acme UK", "acme  uk", "ACME"]);
    await data.suppliers.addAliases(acme.id, ["acme", "Acme Trading"]);

    const saved = await data.suppliers.get(acme.id);
    assert.deepEqual(
      saved?.aliases.map((alias) => alias.name),
      ["acme", "acme trading", "acme uk"],
    );
    const entries = await data.audit.list({ entityId: acme.id });
    assert.deepEqual(
      entries.map((entry) => entry.action),
      ["supplier.alias.add", "supplier.create"],
    );
    assert.deepEqual(entries[0].after, { aliases: ["acme", "acme uk"] });
  });

  test("listWithAliases only returns this shop's suppliers", async () => {
    const mine = await newShop();
    const theirs = await newShop();
    await mine.suppliers.create({ name: "Mine" });
    await theirs.suppliers.create({ name: "Theirs" });
    assert.deepEqual(
      (await mine.suppliers.listWithAliases()).map((s) => s.name),
      ["Mine"],
    );
  });

  test("rejects invalid input", async () => {
    const data = await newShop();
    await assert.rejects(
      async () => data.suppliers.create({ name: "   " }),
      ValidationError,
    );
    await assert.rejects(
      async () => data.suppliers.create({ name: "A", email: "not-an-email" }),
      ValidationError,
    );
    for (const leadTimeDays of [-1, 1.5, Number.NaN, 100_000]) {
      await assert.rejects(
        async () => data.suppliers.create({ name: "A", leadTimeDays }),
        ValidationError,
        String(leadTimeDays),
      );
    }
    assert.equal((await data.suppliers.list()).length, 0);
  });

  test("names are unique within a shop, ignoring case and spacing", async () => {
    const data = await newShop();
    await data.suppliers.create({ name: "Acme Trading" });
    await assert.rejects(
      data.suppliers.create({ name: "Acme Trading" }),
      ConflictError,
    );
    await assert.rejects(
      data.suppliers.create({ name: "ACME  trading" }),
      ConflictError,
    );
    assert.equal((await data.suppliers.list()).length, 1);
  });

  test("findByName matches the name and every alias", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    await data.suppliers.addAlias(acme.id, "ACME Trading Co. Ltd");
    await data.suppliers.addAlias(acme.id, "acme trading co. ltd"); // known spelling: no-op

    assert.equal(
      (await data.suppliers.findByName("acme   TRADING"))?.id,
      acme.id,
    );
    assert.equal(
      (await data.suppliers.findByName("Acme Trading Co. Ltd"))?.id,
      acme.id,
    );
    assert.equal(await data.suppliers.findByName("Someone Else"), null);
    assert.equal((await data.suppliers.get(acme.id))?.aliases.length, 2);
  });

  test("an alias cannot point at two suppliers", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const zeta = await data.suppliers.create({ name: "Zeta Ceramics" });
    await assert.rejects(
      data.suppliers.addAlias(zeta.id, "acme trading"),
      ConflictError,
    );
    await assert.rejects(
      data.suppliers.update(zeta.id, { name: "ACME Trading" }),
      ConflictError,
    );
    assert.equal((await data.suppliers.get(zeta.id))?.name, "Zeta Ceramics");
    assert.equal(
      (await data.suppliers.findByName("Acme Trading"))?.id,
      acme.id,
    );
  });

  test("update changes only the given fields; a rename frees the old name", async () => {
    const data = await newShop();
    const created = await data.suppliers.create({
      name: "Acme Trading",
      email: "orders@acme.example",
      leadTimeDays: 10,
    });
    await data.suppliers.addAlias(created.id, "ACME Co.");

    const renamed = await data.suppliers.update(created.id, {
      name: "Acme Global",
    });
    assert.equal(renamed.name, "Acme Global");
    assert.equal(renamed.email, "orders@acme.example");
    assert.equal(renamed.leadTimeDays, 10);
    assert.equal(
      (await data.suppliers.findByName("Acme Global"))?.id,
      created.id,
    );
    // Aliases the merchant added survive; the old name itself is free for a new supplier.
    assert.equal((await data.suppliers.findByName("acme co."))?.id, created.id);
    assert.equal(await data.suppliers.findByName("Acme Trading"), null);
    const reused = await data.suppliers.create({ name: "Acme Trading" });
    assert.notEqual(reused.id, created.id);

    // A change of case or spacing only is still the same alias.
    await data.suppliers.update(created.id, { name: "ACME  Global" });
    assert.equal((await data.suppliers.get(created.id))?.aliases.length, 2);

    const cleared = await data.suppliers.update(created.id, {
      email: null,
      leadTimeDays: null,
    });
    assert.equal(cleared.name, "ACME Global");
    assert.equal(cleared.email, null);
    assert.equal(cleared.leadTimeDays, null);
  });

  test("removeAlias forgets a spelling but never the supplier's own name", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    await data.suppliers.addAlias(acme.id, "ACME Co.");

    await data.suppliers.removeAlias(acme.id, " acme  CO. ");
    assert.equal(await data.suppliers.findByName("ACME Co."), null);

    await assert.rejects(
      data.suppliers.removeAlias(acme.id, "ACME Co."),
      NotFoundError,
    );
    await assert.rejects(
      data.suppliers.removeAlias(acme.id, "acme trading"),
      ValidationError,
    );
    assert.equal(
      (await data.suppliers.findByName("Acme Trading"))?.id,
      acme.id,
    );
  });

  test("an update that changes nothing writes nothing", async () => {
    const data = await newShop();
    const created = await data.suppliers.create({
      name: "Acme Trading",
      leadTimeDays: 10,
    });

    const same = await data.suppliers.update(created.id, {
      name: " Acme Trading ",
      leadTimeDays: 10,
    });
    const empty = await data.suppliers.update(created.id, {});

    assert.equal(same.updatedAt.getTime(), created.updatedAt.getTime());
    assert.equal(empty.updatedAt.getTime(), created.updatedAt.getTime());
    assert.deepEqual(
      (await data.audit.list()).map((entry) => entry.action),
      ["supplier.create"],
    );
    await assert.rejects(data.suppliers.update("missing", {}), NotFoundError);
  });

  test("remove deletes the supplier with its aliases and item links", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
    });

    await data.suppliers.remove(acme.id);

    assert.equal(await data.suppliers.get(acme.id), null);
    assert.equal(await data.suppliers.findByName("Acme Trading"), null);
    assert.equal(await data.supplierItems.getByInventoryItem(ITEM_1), null);
    await assert.rejects(data.suppliers.remove(acme.id), NotFoundError);
  });
});

describe("supplier items", () => {
  test("listAll returns this shop's links with their supplier, never another shop's", async () => {
    const data = await newShop();
    const other = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading", leadTimeDays: 9 });
    const theirs = await other.suppliers.create({ name: "Other Co" });
    await data.supplierItems.set({ supplierId: acme.id, inventoryItemId: ITEM_1 });
    await other.supplierItems.set({ supplierId: theirs.id, inventoryItemId: ITEM_1 });

    const links = await data.supplierItems.listAll();
    assert.equal(links.length, 1);
    assert.deepEqual(links[0].supplier, { id: acme.id, name: "Acme Trading", leadTimeDays: 9 });
    assert.equal((await other.supplierItems.listAll())[0].supplier.name, "Other Co");
  });

  test("set creates a link with defaults, then updates it", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });

    const created = await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
    });
    assert.equal(created.packSize, 1);
    assert.equal(created.supplierSku, null);

    const updated = await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
      supplierSku: " AC-100 ",
      packSize: 12,
      leadTimeOverrideDays: 21,
    });
    assert.equal(updated.id, created.id);
    assert.deepEqual(
      [updated.supplierSku, updated.packSize, updated.leadTimeOverrideDays],
      ["AC-100", 12, 21],
    );
    assert.equal((await data.supplierItems.listForSupplier(acme.id)).length, 1);
  });

  test("set keeps the fields it is not given; null resets them", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const base = { supplierId: acme.id, inventoryItemId: ITEM_1 };
    await data.supplierItems.set({
      ...base,
      supplierSku: "AC-100",
      packSize: 12,
      leadTimeOverrideDays: 21,
    });

    const partial = await data.supplierItems.set({ ...base, packSize: 6 });
    assert.deepEqual(
      [partial.supplierSku, partial.packSize, partial.leadTimeOverrideDays],
      ["AC-100", 6, 21],
    );

    const reset = await data.supplierItems.set({
      ...base,
      supplierSku: null,
      packSize: null,
      leadTimeOverrideDays: null,
    });
    assert.deepEqual(
      [reset.supplierSku, reset.packSize, reset.leadTimeOverrideDays],
      [null, 1, null],
    );

    // Setting the same values again changes nothing and adds no audit entry.
    const auditCount = (await data.audit.list()).length;
    const same = await data.supplierItems.set({ ...base, packSize: 1 });
    assert.equal(same.updatedAt.getTime(), reset.updatedAt.getTime());
    assert.equal((await data.audit.list()).length, auditCount);
  });

  test("an item has one supplier: linking it to another supplier moves it", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const zeta = await data.suppliers.create({ name: "Zeta Ceramics" });
    await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
      supplierSku: "AC-100",
      packSize: 12,
    });
    const moved = await data.supplierItems.set({
      supplierId: zeta.id,
      inventoryItemId: ITEM_1,
    });

    assert.equal((await data.supplierItems.listForSupplier(acme.id)).length, 0);
    assert.equal(moved.supplierId, zeta.id);
    assert.deepEqual([moved.supplierSku, moved.packSize], ["AC-100", 12]);
  });

  test("keepSupplier refuses to move an item and changes nothing", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme" });
    const borealis = await data.suppliers.create({ name: "Borealis" });
    await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
      packSize: 6,
    });
    const auditsBefore = (await data.audit.list()).length;

    await assert.rejects(
      data.supplierItems.set({
        supplierId: borealis.id,
        inventoryItemId: ITEM_1,
        packSize: 12,
        keepSupplier: true,
      }),
      ConflictError,
    );
    const link = await data.supplierItems.getByInventoryItem(ITEM_1);
    assert.equal(link?.supplierId, acme.id);
    assert.equal(link?.packSize, 6);
    assert.equal((await data.audit.list()).length, auditsBefore);

    // The same supplier and an unlinked item are not conflicts.
    const updated = await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
      packSize: 12,
      keepSupplier: true,
    });
    assert.equal(updated.packSize, 12);
    const created = await data.supplierItems.set({
      supplierId: borealis.id,
      inventoryItemId: ITEM_2,
      keepSupplier: true,
    });
    assert.equal(created.supplierId, borealis.id);
  });

  test("move changes the supplier and nothing else", async () => {
    const data = await newShop();
    const other = await newShop();
    const acme = await data.suppliers.create({ name: "Acme" });
    const borealis = await data.suppliers.create({ name: "Borealis" });
    const foreign = await other.suppliers.create({ name: "Acme" });
    await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
      packSize: 6,
      supplierSku: "AC-1",
      leadTimeOverrideDays: 9,
    });
    assert.equal(await data.supplierItems.countForSupplier(acme.id), 1);

    const moved = await data.supplierItems.move(ITEM_1, borealis.id);
    assert.equal(moved.supplierId, borealis.id);
    assert.equal(moved.packSize, 6);
    assert.equal(moved.supplierSku, "AC-1");
    assert.equal(moved.leadTimeOverrideDays, 9);
    assert.equal(await data.supplierItems.countForSupplier(acme.id), 0);
    assert.equal(await data.supplierItems.countForSupplier(borealis.id), 1);
    // Another shop's rows are not counted.
    assert.equal(await other.supplierItems.countForSupplier(borealis.id), 0);

    const [audit] = await data.audit.list({ entityType: "SupplierItem" });
    assert.equal(audit.action, "supplierItem.update");
    assert.equal((audit.before as { supplierId: string }).supplierId, acme.id);
    assert.equal(
      (audit.after as { supplierId: string }).supplierId,
      borealis.id,
    );

    // Already there: nothing is written.
    const audits = (await data.audit.list()).length;
    await data.supplierItems.move(ITEM_1, borealis.id);
    assert.equal((await data.audit.list()).length, audits);

    // No link to move, an unknown supplier, another shop's supplier or link.
    await assert.rejects(
      data.supplierItems.move(ITEM_2, borealis.id),
      NotFoundError,
    );
    await assert.rejects(
      data.supplierItems.move(ITEM_1, "missing"),
      NotFoundError,
    );
    await assert.rejects(
      data.supplierItems.move(ITEM_1, foreign.id),
      NotFoundError,
    );
    await assert.rejects(
      other.supplierItems.move(ITEM_1, foreign.id),
      NotFoundError,
    );
    assert.equal(await data.supplierItems.getByInventoryItem(ITEM_2), null);
    assert.equal(
      (await data.supplierItems.getByInventoryItem(ITEM_1))?.supplierId,
      borealis.id,
    );
  });

  test("listForItems returns the links of the given items across suppliers", async () => {
    const data = await newShop();
    const other = await newShop();
    const acme = await data.suppliers.create({ name: "Acme" });
    const borealis = await data.suppliers.create({ name: "Borealis" });
    const foreign = await other.suppliers.create({ name: "Acme" });
    await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
    });
    await data.supplierItems.set({
      supplierId: borealis.id,
      inventoryItemId: ITEM_2,
    });
    await other.supplierItems.set({
      supplierId: foreign.id,
      inventoryItemId: "gid://shopify/InventoryItem/1003",
    });

    const links = await data.supplierItems.listForItems([
      ITEM_1,
      ITEM_2,
      ITEM_2,
      "gid://shopify/InventoryItem/1003",
      "gid://shopify/InventoryItem/9999",
    ]);
    assert.deepEqual(
      links.map((link) => [link.inventoryItemId, link.supplierId]).sort(),
      [
        [ITEM_1, acme.id],
        [ITEM_2, borealis.id],
      ],
    );
    assert.deepEqual(await data.supplierItems.listForItems([]), []);

    // More IDs than one query takes.
    const many = Array.from(
      { length: 1200 },
      (_, index) => `gid://shopify/InventoryItem/${5000 + index}`,
    );
    assert.equal(
      (await data.supplierItems.listForItems([...many, ITEM_1])).length,
      1,
    );
  });

  test("rejects invalid input", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    const base = { supplierId: acme.id, inventoryItemId: ITEM_1 };

    for (const inventoryItemId of ["1001", "gid://shopify/Product/1001", ""]) {
      await assert.rejects(
        async () => data.supplierItems.set({ ...base, inventoryItemId }),
        ValidationError,
        inventoryItemId,
      );
    }
    for (const packSize of [0, -3, 2.5]) {
      await assert.rejects(
        async () => data.supplierItems.set({ ...base, packSize }),
        ValidationError,
        String(packSize),
      );
    }
    await assert.rejects(
      data.supplierItems.set({ ...base, supplierId: "missing" }),
      NotFoundError,
    );
    await assert.rejects(data.supplierItems.remove(ITEM_2), NotFoundError);
  });
});

describe("shop isolation", () => {
  test("one shop cannot read another shop's rows", async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    const acme = await shopA.suppliers.create({ name: "Acme Trading" });
    await shopA.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
    });

    assert.deepEqual(await shopB.suppliers.list(), []);
    assert.equal(await shopB.suppliers.get(acme.id), null);
    assert.equal(await shopB.suppliers.findByName("Acme Trading"), null);
    assert.deepEqual(await shopB.supplierItems.listForSupplier(acme.id), []);
    assert.equal(await shopB.supplierItems.getByInventoryItem(ITEM_1), null);
    assert.deepEqual(await shopB.audit.list(), []);
  });

  test("one shop cannot modify or delete another shop's rows", async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    const acme = await shopA.suppliers.create({
      name: "Acme Trading",
      leadTimeDays: 7,
    });
    await shopA.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
      packSize: 6,
    });

    await assert.rejects(
      shopB.suppliers.update(acme.id, { name: "Hijacked" }),
      NotFoundError,
    );
    await assert.rejects(
      shopB.suppliers.addAlias(acme.id, "Hijacked"),
      NotFoundError,
    );
    await assert.rejects(shopB.suppliers.remove(acme.id), NotFoundError);
    await assert.rejects(
      shopB.supplierItems.set({ supplierId: acme.id, inventoryItemId: ITEM_2 }),
      NotFoundError,
    );
    await assert.rejects(shopB.supplierItems.remove(ITEM_1), NotFoundError);

    const untouched = await shopA.suppliers.get(acme.id);
    assert.equal(untouched?.name, "Acme Trading");
    assert.equal(untouched?.leadTimeDays, 7);
    assert.equal(untouched?.aliases.length, 1);
    assert.equal(
      (await shopA.supplierItems.getByInventoryItem(ITEM_1))?.packSize,
      6,
    );
    // Failed attempts leave no trace in either shop's audit log.
    assert.deepEqual(await shopB.audit.list(), []);
    assert.equal((await shopA.audit.list()).length, 2);
  });

  test("the same names and item IDs can exist in two shops independently", async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    const inA = await shopA.suppliers.create({ name: "Acme Trading" });
    const inB = await shopB.suppliers.create({ name: "Acme Trading" });
    await shopA.supplierItems.set({
      supplierId: inA.id,
      inventoryItemId: ITEM_1,
      packSize: 6,
    });
    await shopB.supplierItems.set({
      supplierId: inB.id,
      inventoryItemId: ITEM_1,
      packSize: 24,
    });

    assert.notEqual(inA.id, inB.id);
    assert.equal(
      (await shopA.suppliers.findByName("acme trading"))?.id,
      inA.id,
    );
    assert.equal(
      (await shopB.suppliers.findByName("acme trading"))?.id,
      inB.id,
    );
    assert.equal(
      (await shopA.supplierItems.getByInventoryItem(ITEM_1))?.packSize,
      6,
    );
    assert.equal(
      (await shopB.supplierItems.getByInventoryItem(ITEM_1))?.packSize,
      24,
    );
  });

  test("the database itself rejects a child row that points at another shop's supplier", async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    const acme = await shopA.suppliers.create({ name: "Acme Trading" });

    // Bypass the data layer on purpose: this is the last line of defence.
    await assert.rejects(
      testDb.db.supplierItem.create({
        data: {
          shopId: shopB.shopId,
          supplierId: acme.id,
          inventoryItemId: ITEM_1,
        },
      }),
    );
    await assert.rejects(
      testDb.db.supplierAlias.create({
        data: { shopId: shopB.shopId, supplierId: acme.id, name: "hijacked" },
      }),
    );
  });

  test("deleting a shop removes all of its rows and nothing else", async () => {
    const shopA = await newShop();
    const shopB = await newShop();
    const inA = await shopA.suppliers.create({ name: "Acme Trading" });
    await shopA.supplierItems.set({
      supplierId: inA.id,
      inventoryItemId: ITEM_1,
    });
    await shopB.suppliers.create({ name: "Acme Trading" });

    await testDb.db.shop.delete({ where: { id: shopA.shopId } });

    const where = { shopId: shopA.shopId };
    assert.equal(await testDb.db.supplier.count({ where }), 0);
    assert.equal(await testDb.db.supplierAlias.count({ where }), 0);
    assert.equal(await testDb.db.supplierItem.count({ where }), 0);
    assert.equal(await testDb.db.auditEntry.count({ where }), 0);
    assert.equal((await shopB.suppliers.list()).length, 1);
    assert.equal((await shopB.audit.list()).length, 1);
  });
});

describe("audit", () => {
  test("every write records actor, action, before and after", async () => {
    const data = await newShop("user:42");
    const acme = await data.suppliers.create({
      name: "Acme Trading",
      leadTimeDays: 7,
    });
    await data.suppliers.update(acme.id, { leadTimeDays: 10 });
    await data.suppliers.remove(acme.id);

    const entries = (
      await data.audit.list({ entityType: "Supplier", entityId: acme.id })
    ).reverse();
    assert.deepEqual(
      entries.map((entry) => entry.action),
      ["supplier.create", "supplier.update", "supplier.delete"],
    );
    assert.ok(entries.every((entry) => entry.actor === "user:42"));

    const [created, updated, deleted] = entries;
    const initial = { name: "Acme Trading", email: null, leadTimeDays: 7 };
    assert.equal(created.before, null);
    assert.deepEqual(created.after, initial);
    assert.deepEqual(updated.before, initial);
    assert.deepEqual(updated.after, { ...initial, leadTimeDays: 10 });
    assert.deepEqual(deleted.before, {
      ...initial,
      leadTimeDays: 10,
      aliases: ["acme trading"],
      items: [],
    });
    assert.equal(deleted.after, null);
  });

  test("a failed write records nothing", async () => {
    const data = await newShop();
    await data.suppliers.create({ name: "Acme Trading" });
    await assert.rejects(
      data.suppliers.create({ name: "Acme Trading" }),
      ConflictError,
    );
    assert.equal((await data.audit.list()).length, 1);
  });

  test("record stores a custom entry and list filters and limits", async () => {
    const data = await newShop("system");
    await data.audit.record({
      action: "invoice.approve",
      entityType: "Invoice",
      entityId: "inv_1",
      before: { unitCost: "4.10" },
      after: { unitCost: "4.35" },
    });
    await data.audit.record({
      action: "invoice.approve",
      entityType: "Invoice",
      entityId: "inv_2",
    });

    const forOne = await data.audit.list({
      entityType: "Invoice",
      entityId: "inv_1",
    });
    assert.equal(forOne.length, 1);
    assert.equal(forOne[0].actor, "system");
    assert.deepEqual(forOne[0].after, { unitCost: "4.35" });
    assert.equal((await data.audit.list({ limit: 1 })).length, 1);
    assert.equal((await data.audit.list({ limit: 0 })).length, 1);
    assert.equal((await data.audit.list({ limit: Number.NaN })).length, 2);
    await assert.rejects(data.audit.record({ action: "  " }), ValidationError);
  });

  test("record joins the caller's transaction", async () => {
    const data = await newShop();
    await assert.rejects(
      testDb.db.$transaction(async (tx) => {
        await data.audit.record({ action: "invoice.approve" }, tx);
        throw new Error("the write this entry describes failed");
      }),
    );
    assert.deepEqual(await data.audit.list(), []);

    await testDb.db.$transaction((tx) =>
      data.audit.record({ action: "invoice.approve" }, tx),
    );
    assert.equal((await data.audit.list()).length, 1);
  });

  test("removing a supplier keeps a snapshot of its aliases and item links", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Trading" });
    await data.suppliers.addAlias(acme.id, "ACME Co.");
    await data.supplierItems.set({
      supplierId: acme.id,
      inventoryItemId: ITEM_1,
      supplierSku: "AC-100",
      packSize: 12,
    });

    await data.suppliers.remove(acme.id);

    const [entry] = await data.audit.list({
      entityType: "Supplier",
      entityId: acme.id,
      limit: 1,
    });
    assert.equal(entry.action, "supplier.delete");
    assert.deepEqual(entry.before, {
      name: "Acme Trading",
      email: null,
      leadTimeDays: null,
      aliases: ["acme co.", "acme trading"],
      items: [
        {
          supplierId: acme.id,
          inventoryItemId: ITEM_1,
          supplierSku: "AC-100",
          packSize: 12,
          leadTimeOverrideDays: null,
        },
      ],
    });
  });
});

describe("normalizeSupplierName", () => {
  test("ignores case, spacing and Unicode width", () => {
    assert.equal(normalizeSupplierName("  ACME   Trading "), "acme trading");
    assert.equal(normalizeSupplierName("Ａｃｍｅ"), "acme");
  });
});
