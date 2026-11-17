// Run: node --test app/lib/item-title.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { itemTitle } from "./item-title.ts";

describe("itemTitle", () => {
  test("joins the product and its variant", () => {
    assert.equal(itemTitle("Mug", "Blue"), "Mug · Blue");
    assert.equal(itemTitle(" Mug ", " Blue / Large "), "Mug · Blue / Large");
  });

  test("a product without a variant name stands alone", () => {
    assert.equal(itemTitle("Mug", null), "Mug");
    assert.equal(itemTitle("Mug", undefined), "Mug");
    assert.equal(itemTitle("Mug", "  "), "Mug");
  });

  test("a missing product title leaves the variant, or a placeholder", () => {
    assert.equal(itemTitle(null, "Blue"), "Blue");
    assert.equal(itemTitle(null, null), "Untitled item");
    assert.equal(itemTitle("", " "), "Untitled item");
  });
});
