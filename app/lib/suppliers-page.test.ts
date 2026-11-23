// Run: node --test app/lib/suppliers-page.test.ts
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { NotFoundError, ensureShop, shopData } from "./shop-data.ts";
import type { ShopData } from "./shop-data.ts";
import {
  ShopifyAccessError,
  ShopifyLimitError,
  ShopifyThrottledError,
} from "./shopify/client.ts";
import {
  addSpellingsFromForm,
  addedSupplierName,
  createSupplierFromForm,
  lacksEmail,
  loadSuppliersPage,
  suppliersPageAfter,
  updateSupplierFromForm,
  withoutShopName,
} from "./suppliers-page.ts";
import type { SavedSupplier, SupplierSources } from "./suppliers-page.ts";
import { createTestDb } from "./test-db.ts";
import type { TestDb } from "./test-db.ts";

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

function sources(overrides: Partial<SupplierSources> = {}): SupplierSources {
  return {
    listSuppliers: async () => [],
    listVendors: async () => [],
    listOrderSupplierNames: async () => [],
    getShopName: async () => null,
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

describe("lacksEmail", () => {
  test("null, empty and blank all count as no email", () => {
    assert.equal(lacksEmail({ email: null }), true);
    assert.equal(lacksEmail({ email: "" }), true);
    assert.equal(lacksEmail({ email: "   " }), true);
    assert.equal(lacksEmail({ email: "orders@acme.example" }), false);
  });
});

describe("loadSuppliersPage", () => {
  test("an empty store has nothing to show", async () => {
    assert.deepEqual(await loadSuppliersPage(sources()), {
      suppliers: [],
      missingEmail: 0,
      suggestions: [],
      shopifyProblem: null,
    });
  });

  test("lists saved suppliers with where Shopify mentions them", async () => {
    const page = await loadSuppliersPage(
      sources({
        listSuppliers: async () => [
          saved("s1", "Acme Trading", {
            email: "orders@acme.example",
            leadTimeDays: 14,
          }),
          saved("s2", "Borealis Paper"),
        ],
        listVendors: async () => ["Acme Trading"],
        // "ACME TRADING" differs from the saved name only in case, so it is not listed.
        listOrderSupplierNames: async () => [
          "ACME Trading Ltd",
          "ACME TRADING",
        ],
      }),
    );
    assert.deepEqual(page.suppliers, [
      {
        id: "s1",
        name: "Acme Trading",
        email: "orders@acme.example",
        leadTimeDays: 14,
        sources: ["vendor", "purchase_order"],
        alsoWrittenAs: ["ACME Trading Ltd"],
      },
      {
        id: "s2",
        name: "Borealis Paper",
        email: null,
        leadTimeDays: null,
        sources: [],
        alsoWrittenAs: [],
      },
    ]);
    assert.equal(page.missingEmail, 1);
    assert.deepEqual(page.suggestions, []);
  });

  test("names that are not saved yet become suggestions", async () => {
    const page = await loadSuppliersPage(
      sources({
        listSuppliers: async () => [
          saved("s1", "Acme Ltd"),
          saved("s2", "Acme Inc"),
        ],
        listVendors: async () => ["Cedar & Co", "Acme"],
        listOrderSupplierNames: async () => ["Cedar and Co", "Cedar & Co"],
      }),
    );
    assert.deepEqual(page.suggestions, [
      {
        name: "Acme",
        otherSpellings: [],
        sources: ["vendor"],
        similarTo: [
          { id: "s1", name: "Acme Ltd" },
          { id: "s2", name: "Acme Inc" },
        ],
      },
      {
        name: "Cedar & Co",
        otherSpellings: ["Cedar and Co"],
        sources: ["vendor", "purchase_order"],
        similarTo: [],
      },
    ]);
  });

  test("the store's own name is not offered as a supplier", async () => {
    const page = await loadSuppliersPage(
      sources({
        listVendors: async () => ["Maple Street Goods", "Borealis Paper"],
        getShopName: async () => "maple street goods",
      }),
    );
    assert.deepEqual(
      page.suggestions.map((suggestion) => suggestion.name),
      ["Borealis Paper"],
    );
  });

  test("the store's name on a product does not count as a sighting of a similar supplier", async () => {
    const page = await loadSuppliersPage(
      sources({
        listSuppliers: async () => [saved("s1", "Maple Street Goods Ltd")],
        listVendors: async () => ["Maple Street Goods"],
        getShopName: async () => "Maple Street Goods",
      }),
    );
    assert.deepEqual(page.suppliers[0].sources, []);
    assert.deepEqual(page.suppliers[0].alsoWrittenAs, []);
    assert.deepEqual(page.suggestions, []);
  });

  test("a name the merchant typed is kept even when it resembles the store's", async () => {
    const page = await loadSuppliersPage(
      sources({
        // A legal form makes it a different spelling; only the merchant can have typed it.
        listVendors: async () => [
          "Maple Street Goods",
          "Maple Street Goods Ltd",
        ],
        // Purchase order names are always typed by the merchant.
        listOrderSupplierNames: async () => ["Maple Street Goods"],
        getShopName: async () => "Maple Street Goods",
      }),
    );
    assert.deepEqual(page.suggestions, [
      {
        name: "Maple Street Goods Ltd",
        otherSpellings: ["Maple Street Goods"],
        sources: ["vendor", "purchase_order"],
        similarTo: [],
      },
    ]);
  });

  test("a saved supplier named like the store keeps its sources", async () => {
    const page = await loadSuppliersPage(
      sources({
        listSuppliers: async () => [saved("s1", "Maple Street Goods")],
        listVendors: async () => ["Maple Street Goods", "Borealis Paper"],
        getShopName: async () => "Maple Street Goods",
      }),
    );
    assert.deepEqual(
      page.suppliers.map((supplier) => [supplier.name, supplier.sources]),
      [["Maple Street Goods", ["vendor"]]],
    );
    assert.deepEqual(
      page.suggestions.map((suggestion) => suggestion.name),
      ["Borealis Paper"],
    );
  });

  test("when the store's name cannot be read nothing is hidden and no problem is shown", async () => {
    const reports: string[] = [];
    const page = await loadSuppliersPage(
      sources({
        listVendors: async () => ["Maple Street Goods"],
        getShopName: async () => {
          throw new ShopifyThrottledError(4);
        },
        reportFailure: (what) => {
          reports.push(what);
        },
      }),
    );
    assert.deepEqual(
      page.suggestions.map((suggestion) => suggestion.name),
      ["Maple Street Goods"],
    );
    assert.equal(page.shopifyProblem, null);
    assert.deepEqual(reports, ["shop name"]);

    await assert.rejects(
      loadSuppliersPage(
        sources({
          getShopName: async () => {
            throw new TypeError("bug");
          },
        }),
      ),
      TypeError,
    );
  });

  test("a Shopify failure still lists the saved suppliers and what could be read", async () => {
    const page = await loadSuppliersPage(
      sources({
        listSuppliers: async () => [saved("s1", "Acme Trading")],
        listVendors: async () => ["Borealis Paper", "Acme Trading"],
        listOrderSupplierNames: async () => {
          throw new ShopifyAccessError("denied");
        },
      }),
    );
    assert.equal(page.shopifyProblem, "access");
    assert.deepEqual(
      page.suppliers.map((supplier) => [supplier.name, supplier.sources]),
      [["Acme Trading", ["vendor"]]],
    );
    // The vendor list was read, so its names are still offered.
    assert.deepEqual(
      page.suggestions.map((suggestion) => suggestion.name),
      ["Borealis Paper"],
    );

    const bothFailed = await loadSuppliersPage(
      sources({
        listSuppliers: async () => [saved("s1", "Acme Trading")],
        listVendors: async () => {
          throw new ShopifyLimitError("too many");
        },
        listOrderSupplierNames: async () => {
          throw new ShopifyAccessError("denied");
        },
      }),
    );
    assert.equal(bothFailed.shopifyProblem, "limit");
    assert.equal(bothFailed.suppliers.length, 1);
    assert.deepEqual(bothFailed.suggestions, []);
  });

  test("each failed Shopify read is reported with what was being read", async () => {
    const reports: [string, Error][] = [];
    const limit = new ShopifyLimitError("too many");
    const denied = new ShopifyAccessError("denied");
    await loadSuppliersPage(
      sources({
        listVendors: async () => {
          throw limit;
        },
        listOrderSupplierNames: async () => {
          throw denied;
        },
        reportFailure: (what, error) => {
          reports.push([what, error]);
        },
      }),
    );
    assert.deepEqual(reports, [
      ["product vendors", limit],
      ["purchase order supplier names", denied],
    ]);

    reports.length = 0;
    await loadSuppliersPage(
      sources({
        reportFailure: (what, error) => {
          reports.push([what, error]);
        },
      }),
    );
    assert.deepEqual(reports, []);

    const throttled = await loadSuppliersPage(
      sources({
        listVendors: async () => {
          throw new ShopifyThrottledError(4);
        },
      }),
    );
    assert.equal(throttled.shopifyProblem, "throttled");
  });

  test("other errors are not swallowed", async () => {
    await assert.rejects(
      loadSuppliersPage(
        sources({
          listVendors: async () => {
            throw new TypeError("bug");
          },
        }),
      ),
      TypeError,
    );
    await assert.rejects(
      loadSuppliersPage(
        sources({
          listSuppliers: async () => {
            throw new Error("database down");
          },
        }),
      ),
      /database down/,
    );
  });
});

describe("withoutShopName", () => {
  const vendors = ["Acme Trading", "Maple Street Goods", "Borealis Paper"];

  test("drops the store's name whatever its case or spacing", () => {
    for (const shopName of [
      "Maple Street Goods",
      "MAPLE STREET GOODS",
      "  maple   street goods ",
    ]) {
      assert.deepEqual(withoutShopName(vendors, shopName, []), [
        "Acme Trading",
        "Borealis Paper",
      ]);
    }
  });

  test("keeps names that only resemble the store's", () => {
    const similar = [
      "Maple Street Goods Ltd",
      "The Maple Street Goods",
      "Maple Street",
      "Maple-Street Goods",
    ];
    assert.deepEqual(
      withoutShopName(similar, "Maple Street Goods", []),
      similar,
    );
  });

  test("keeps everything when the store's name is unknown", () => {
    assert.deepEqual(withoutShopName(vendors, null, []), vendors);
  });

  test("keeps the name once the merchant saved it as a supplier or a spelling", () => {
    assert.deepEqual(
      withoutShopName(vendors, "Maple Street Goods", [
        { name: "MAPLE STREET GOODS", aliases: [] },
      ]),
      vendors,
    );
    assert.deepEqual(
      withoutShopName(vendors, "Maple Street Goods", [
        { name: "Maple Wholesale", aliases: [{ name: "maple street goods" }] },
      ]),
      vendors,
    );
    // A supplier with a similar but different name does not keep it.
    assert.deepEqual(
      withoutShopName(vendors, "Maple Street Goods", [
        { name: "Maple Street Goods Ltd", aliases: [] },
      ]),
      ["Acme Trading", "Borealis Paper"],
    );
  });

  test("does not change the list it was given", () => {
    const given = [...vendors];
    withoutShopName(given, "Maple Street Goods", []);
    assert.deepEqual(given, vendors);
  });
});

describe("supplier forms", () => {
  let testDb: TestDb;
  let shopCounter = 0;

  async function newShop(): Promise<ShopData> {
    shopCounter += 1;
    const shop = await ensureShop(
      testDb.db,
      `suppliers-page-${shopCounter}.myshopify.com`,
    );
    return shopData(testDb.db, { shopId: shop.id, actor: "user:7" });
  }

  before(async () => {
    testDb = await createTestDb();
  });

  after(async () => {
    await testDb.close();
  });

  test("create saves the supplier, its spellings and an audit entry", async () => {
    const data = await newShop();
    const result = await createSupplierFromForm(
      data,
      form({
        name: "  Acme Trading ",
        email: " orders@acme.example ",
        leadTimeDays: "14",
        spelling: ["ACME Trading Ltd", "Acme Trading", ""],
      }),
    );
    assert.equal(result.ok, true);
    if (!result.ok) return;

    const supplier = await data.suppliers.get(result.supplierId);
    assert.equal(supplier?.name, "Acme Trading");
    assert.equal(supplier?.email, "orders@acme.example");
    assert.equal(supplier?.leadTimeDays, 14);
    assert.deepEqual(
      supplier?.aliases.map((alias) => alias.name),
      ["acme trading", "acme trading ltd"],
    );
    assert.equal(
      (await data.suppliers.findByName("acme TRADING ltd"))?.id,
      result.supplierId,
    );

    const [entry] = await data.audit.list({ entityId: result.supplierId });
    assert.equal(entry.action, "supplier.create");
    assert.equal(entry.actor, "user:7");
  });

  test("create accepts a name alone", async () => {
    const data = await newShop();
    const result = await createSupplierFromForm(data, form({ name: "Cedar" }));
    assert.equal(result.ok, true);
    const [supplier] = await data.suppliers.list();
    assert.equal(supplier.email, null);
    assert.equal(supplier.leadTimeDays, null);
  });

  test("rejects a missing name, a bad email and a bad lead time", async () => {
    const data = await newShop();

    const blank = await createSupplierFromForm(
      data,
      form({ name: "  ", email: "", leadTimeDays: "soon" }),
    );
    assert.deepEqual(blank, {
      ok: false,
      values: { name: "", email: "", leadTimeDays: "soon" },
      errors: {
        name: "Enter the supplier's name",
        leadTimeDays: "Enter a whole number of days, or leave this empty",
      },
    });

    for (const leadTimeDays of ["-1", "1.5", "1e2", "0x10", "٣"]) {
      const result = await createSupplierFromForm(
        data,
        form({ name: "Acme", leadTimeDays }),
      );
      assert.equal(result.ok, false, leadTimeDays);
      if (!result.ok) assert.ok(result.errors.leadTimeDays, leadTimeDays);
    }

    const tooLong = await createSupplierFromForm(
      data,
      form({ name: "Acme", leadTimeDays: "99999" }),
    );
    assert.equal(tooLong.ok, false);
    if (!tooLong.ok) {
      assert.equal(
        tooLong.errors.leadTimeDays,
        "Enter a number of days from 0 to 3650",
      );
    }

    const badEmail = await createSupplierFromForm(
      data,
      form({ name: "Acme", email: "orders at acme" }),
    );
    assert.equal(badEmail.ok, false);
    if (!badEmail.ok) {
      assert.equal(badEmail.errors.email, "Enter a valid email address");
      assert.equal(badEmail.values.email, "orders at acme");
    }

    // Nothing was written by any of the rejected forms.
    assert.deepEqual(await data.suppliers.list(), []);
    assert.deepEqual(await data.audit.list(), []);
  });

  test("a name that is already taken is reported on the name field", async () => {
    const data = await newShop();
    await data.suppliers.create({ name: "Acme Trading" });
    const result = await createSupplierFromForm(
      data,
      form({ name: "ACME  trading" }),
    );
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(
        result.errors.name,
        "A supplier with this name already exists",
      );
    }

    // A spelling that belongs to another supplier blocks the whole create.
    const viaSpelling = await createSupplierFromForm(
      data,
      form({ name: "Acme UK", spelling: ["Acme Trading"] }),
    );
    assert.equal(viaSpelling.ok, false);
    assert.equal((await data.suppliers.list()).length, 1);
  });

  test("ignores fields that are not text and caps the spellings", async () => {
    const data = await newShop();
    const withFile = new FormData();
    withFile.append("name", new Blob(["Acme"]), "name.txt");
    const result = await createSupplierFromForm(data, withFile);
    assert.equal(result.ok, false);

    const many = await createSupplierFromForm(
      data,
      form({
        name: "Acme",
        spelling: Array.from({ length: 51 }, (_, i) => `Acme ${i}`),
      }),
    );
    assert.equal(many.ok, false);
    if (!many.ok) assert.ok(many.errors.form);
    assert.deepEqual(await data.suppliers.list(), []);
  });

  test("update changes the fields and clears the ones left empty", async () => {
    const data = await newShop();
    const supplier = await data.suppliers.create({
      name: "Acme",
      email: "old@acme.example",
      leadTimeDays: 7,
    });

    const result = await updateSupplierFromForm(
      data,
      supplier.id,
      form({ name: "Acme Trading", email: "", leadTimeDays: "" }),
    );
    assert.deepEqual(result, { ok: true, supplierId: supplier.id });
    const after = await data.suppliers.get(supplier.id);
    assert.equal(after?.name, "Acme Trading");
    assert.equal(after?.email, null);
    assert.equal(after?.leadTimeDays, null);

    const [entry] = await data.audit.list({ entityId: supplier.id });
    assert.equal(entry.action, "supplier.update");
  });

  test("update reports validation errors and keeps the old values", async () => {
    const data = await newShop();
    const supplier = await data.suppliers.create({ name: "Acme" });
    await data.suppliers.create({ name: "Borealis" });

    const badEmail = await updateSupplierFromForm(
      data,
      supplier.id,
      form({ name: "Acme", email: "nope", leadTimeDays: "3" }),
    );
    assert.equal(badEmail.ok, false);
    if (!badEmail.ok) assert.ok(badEmail.errors.email);

    const taken = await updateSupplierFromForm(
      data,
      supplier.id,
      form({ name: "borealis" }),
    );
    assert.equal(taken.ok, false);
    if (!taken.ok) assert.ok(taken.errors.name);

    const after = await data.suppliers.get(supplier.id);
    assert.equal(after?.name, "Acme");
    assert.equal(after?.leadTimeDays, null);
  });

  test("spellings can be attached to an existing supplier", async () => {
    const data = await newShop();
    const acme = await data.suppliers.create({ name: "Acme Ltd" });
    const other = await data.suppliers.create({ name: "Acme Inc" });

    const result = await addSpellingsFromForm(
      data,
      form({ supplierId: acme.id, spelling: ["Acme", "ACME Ltd."] }),
    );
    assert.deepEqual(result, { ok: true });
    assert.equal((await data.suppliers.findByName("acme"))?.id, acme.id);
    assert.equal((await data.suppliers.findByName("Acme Ltd."))?.id, acme.id);
    const [entry] = await data.audit.list({ entityId: acme.id });
    assert.equal(entry.action, "supplier.alias.add");
    assert.deepEqual(entry.after, { aliases: ["acme", "acme ltd."] });

    // A spelling that already belongs to another supplier is refused, and nothing is saved.
    const taken = await addSpellingsFromForm(
      data,
      form({ supplierId: other.id, spelling: ["Acme West", "acme"] }),
    );
    assert.deepEqual(taken, {
      ok: false,
      error: "Another supplier already uses this name",
    });
    assert.equal(await data.suppliers.findByName("Acme West"), null);

    const empty = await addSpellingsFromForm(
      data,
      form({ supplierId: acme.id }),
    );
    assert.equal(empty.ok, false);
    const noSupplier = await addSpellingsFromForm(
      data,
      form({ spelling: "Acme" }),
    );
    assert.equal(noSupplier.ok, false);
  });

  test("spellings cannot be attached to another shop's supplier", async () => {
    const mine = await newShop();
    const theirs = await newShop();
    const supplier = await theirs.suppliers.create({ name: "Acme" });
    await assert.rejects(
      addSpellingsFromForm(
        mine,
        form({ supplierId: supplier.id, spelling: "Acme UK" }),
      ),
      NotFoundError,
    );
    assert.equal(await theirs.suppliers.findByName("Acme UK"), null);
  });

  test("update cannot reach another shop's supplier", async () => {
    const mine = await newShop();
    const theirs = await newShop();
    const supplier = await theirs.suppliers.create({ name: "Acme" });

    await assert.rejects(
      updateSupplierFromForm(mine, supplier.id, form({ name: "Taken over" })),
      NotFoundError,
    );
    assert.equal((await theirs.suppliers.get(supplier.id))?.name, "Acme");
  });
});

describe("after a submission", () => {
  test("the address names the added supplier and keys the form", () => {
    assert.equal(suppliersPageAfter(null, ""), "/app/suppliers");
    assert.equal(
      suppliersPageAfter("sup_1", "sup_1"),
      "/app/suppliers?added=sup_1&form=sup_1",
    );
    assert.equal(
      suppliersPageAfter("sup_2", "sup_1"),
      "/app/suppliers?added=sup_2&form=sup_1",
    );
    assert.equal(
      suppliersPageAfter(null, "sup_1"),
      "/app/suppliers?form=sup_1",
    );
  });

  test("a form key that is not a plain ID is dropped", () => {
    assert.equal(
      suppliersPageAfter("sup_1", "a&b=c"),
      "/app/suppliers?added=sup_1",
    );
    assert.equal(
      suppliersPageAfter("sup_1", "x".repeat(65)),
      "/app/suppliers?added=sup_1",
    );
  });

  test("the confirmation names a supplier that is still saved", () => {
    const suppliers = [
      { id: "sup_1", name: "Acme Trading" },
      { id: "sup_2", name: "Kestrel Supply" },
    ];
    assert.equal(addedSupplierName(suppliers, "sup_2"), "Kestrel Supply");
    assert.equal(addedSupplierName(suppliers, "gone"), null);
    assert.equal(addedSupplierName(suppliers, null), null);
  });
});
