// Run: node --test app/lib/supplier-names.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { matchKey, matchNames } from "./supplier-names.ts";
import type { KnownSupplier, NameSighting } from "./supplier-names.ts";

const vendor = (name: string): NameSighting => ({ name, source: "vendor" });
const order = (name: string): NameSighting => ({
  name,
  source: "purchase_order",
});

describe("matchKey", () => {
  test("ignores case, spacing, punctuation and legal forms", () => {
    const key = matchKey("Acme Trading");
    for (const spelling of [
      "ACME  TRADING",
      "Acme Trading Ltd",
      "Acme Trading Co., Ltd.",
      "acme-trading",
      "The Acme Trading Company",
      "Ａｃｍｅ Trading",
    ]) {
      assert.equal(matchKey(spelling), key, spelling);
    }
  });

  test("treats & and + as and; drops apostrophes", () => {
    assert.equal(matchKey("Smith & Sons"), matchKey("Smith and Sons"));
    assert.equal(matchKey("Smith + Sons"), matchKey("Smith and Sons"));
    assert.equal(matchKey("Baker's Supply"), matchKey("Bakers Supply"));
  });

  test("keeps different suppliers apart", () => {
    assert.notEqual(matchKey("Acme Trading"), matchKey("Acme Tools"));
    assert.notEqual(matchKey("Acme"), matchKey("Acme Trading"));
  });

  test("never reduces a name to nothing", () => {
    assert.equal(matchKey("Limited"), "limited");
    assert.equal(matchKey("Co Ltd"), "co");
    assert.equal(matchKey("The"), "the");
    assert.equal(matchKey("***"), "***");
  });

  test("handles non-Latin names", () => {
    assert.equal(matchKey("Ülker Gıda"), matchKey("ülker  gıda"));
    assert.equal(matchKey("山田商店"), "山田商店");
  });

  test("keeps combining marks, which are the vowels in some scripts", () => {
    assert.notEqual(matchKey("किताब घर"), matchKey("कुतुब घर"));
    assert.notEqual(matchKey("ร้านกาแฟ"), matchKey("รานกาแฟ"));
    assert.equal(matchKey("किताब घर"), matchKey("किताब-घर"));
  });
});

describe("matchNames", () => {
  test("merges spelling variants into one suggestion", () => {
    const { matched, unmatched } = matchNames(
      [
        vendor("Acme Trading"),
        order("ACME Trading Ltd"),
        order("Acme Trading"),
        order("acme trading"),
        vendor("Borealis Paper"),
      ],
      [],
    );
    assert.equal(matched.size, 0);
    assert.deepEqual(unmatched, [
      {
        name: "Acme Trading",
        spellings: ["Acme Trading", "ACME Trading Ltd"],
        sources: ["vendor", "purchase_order"],
        possibleSupplierIds: [],
      },
      {
        name: "Borealis Paper",
        spellings: ["Borealis Paper"],
        sources: ["vendor"],
        possibleSupplierIds: [],
      },
    ]);
  });

  test("a product vendor's spelling names the group, however often orders say otherwise", () => {
    const { unmatched } = matchNames(
      [order("ACME LTD"), order("ACME LTD"), vendor("Acme")],
      [],
    );
    assert.equal(unmatched[0].name, "Acme");
    assert.deepEqual(unmatched[0].spellings, ["Acme", "ACME LTD"]);
  });

  test("without a vendor the most frequent spelling wins; ties go to the longer one", () => {
    const frequent = matchNames(
      [order("Acme"), order("ACME LTD"), order("ACME LTD")],
      [],
    );
    assert.equal(frequent.unmatched[0].name, "ACME LTD");

    const tie = matchNames([vendor("Acme"), vendor("Acme Ltd")], []);
    assert.equal(tie.unmatched[0].name, "Acme Ltd");
  });

  test("the casing shown is the vendor's, else the most frequent one", () => {
    const fromOrders = matchNames(
      [order("ACME"), order("Acme"), order("Acme")],
      [],
    );
    assert.deepEqual(fromOrders.unmatched[0].spellings, ["Acme"]);

    const fromVendor = matchNames(
      [order("Acme"), order("Acme"), order("Acme"), vendor("ACME")],
      [],
    );
    assert.deepEqual(fromVendor.unmatched[0].spellings, ["ACME"]);
  });

  test("drops empty names and tidies spacing", () => {
    const { unmatched } = matchNames(
      [vendor(""), vendor("   "), vendor("  Acme   Trading ")],
      [],
    );
    assert.deepEqual(
      unmatched.map((group) => group.spellings),
      [["Acme Trading"]],
    );
  });

  test("a saved spelling matches its supplier exactly", () => {
    const known: KnownSupplier[] = [
      { id: "s1", name: "Acme Trading", aliases: ["acme uk"] },
    ];
    const { matched, unmatched } = matchNames(
      [vendor("ACME UK"), order("Acme Trading")],
      known,
    );
    assert.deepEqual(unmatched, []);
    assert.deepEqual(matched.get("s1"), {
      spellings: ["ACME UK", "Acme Trading"],
      sources: ["vendor", "purchase_order"],
    });
  });

  test("a loose match is assigned when it points at one supplier", () => {
    const known: KnownSupplier[] = [
      { id: "s1", name: "Acme Trading", aliases: [] },
      { id: "s2", name: "Borealis Paper", aliases: [] },
    ];
    const { matched, unmatched } = matchNames(
      [order("Acme Trading Co., Ltd."), vendor("Cedar & Co")],
      known,
    );
    assert.deepEqual(matched.get("s1"), {
      spellings: ["Acme Trading Co., Ltd."],
      sources: ["purchase_order"],
    });
    assert.equal(matched.has("s2"), false);
    assert.deepEqual(
      unmatched.map((group) => group.name),
      ["Cedar & Co"],
    );
  });

  test("a loose match on two suppliers is left for the merchant", () => {
    const known: KnownSupplier[] = [
      { id: "s2", name: "Acme Ltd", aliases: [] },
      { id: "s1", name: "Acme Inc", aliases: [] },
    ];
    const { matched, unmatched } = matchNames(
      [vendor("Acme"), order("ACME INC")],
      known,
    );
    // The exact spelling still finds its supplier.
    assert.deepEqual(matched.get("s1")?.spellings, ["ACME INC"]);
    assert.equal(matched.has("s2"), false);
    assert.deepEqual(unmatched, [
      {
        name: "Acme",
        spellings: ["Acme"],
        sources: ["vendor"],
        possibleSupplierIds: ["s1", "s2"],
      },
    ]);
  });

  test("the result does not depend on the order of the input", () => {
    const sightings = [
      vendor("Acme"),
      order("Borealis Paper"),
      order("Acme Ltd"),
      vendor("Cedar"),
    ];
    const forward = matchNames(sightings, []);
    const backward = matchNames([...sightings].reverse(), []);
    assert.deepEqual(forward.unmatched, backward.unmatched);
  });
});
