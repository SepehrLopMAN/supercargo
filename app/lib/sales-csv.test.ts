import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { parseSalesCsv, skuKey } from "./sales-csv.ts";

describe("parseSalesCsv", () => {
  test("reads SKU and units sold, adding up repeated SKUs case-insensitively", () => {
    const result = parseSalesCsv("SKU,Units sold\nMUG-1,10\nmug-1 ,4\nTAPE,\"1,204\"\n");
    assert.ok(result.ok);
    assert.deepEqual([...result.units], [["mug-1", 14], ["tape", 1204]]);
    assert.equal(result.rows, 3);
    assert.equal(result.skipped, 0);
  });

  test("finds the header below a title row and accepts report spellings", () => {
    const text = "Sales by variant,,\n\nProduct title,Product variant SKU,Net items sold\nMug,MUG-1,7.0\n";
    const result = parseSalesCsv(text);
    assert.ok(result.ok);
    assert.equal(result.units.get("mug-1"), 7);
  });

  test("skips rows without a SKU or a whole number, and ignores blank rows", () => {
    const result = parseSalesCsv("sku;qty\n;5\nA;2.5\nB;x\n\nC;3\n");
    assert.ok(result.ok);
    assert.deepEqual([...result.units], [["c", 3]]);
    assert.equal(result.skipped, 3);
  });

  test("returns reduce the total, never below zero", () => {
    const result = parseSalesCsv("SKU,Quantity\nA,5\nA,-2\nB,1\nB,-3\n");
    assert.ok(result.ok);
    assert.equal(result.units.get("a"), 3);
    assert.equal(result.units.get("b"), 0);
  });

  test("a file without the two columns is refused", () => {
    const result = parseSalesCsv("Name,Total\nMug,12.00\n");
    assert.equal(result.ok, false);
  });

  test("an absurd unit count is skipped as a misread column", () => {
    const result = parseSalesCsv("SKU,Units sold\nA,99999999999\n");
    assert.ok(result.ok);
    assert.equal(result.units.size, 0);
    assert.equal(result.skipped, 1);
  });

  test("skuKey trims and lower-cases", () => {
    assert.equal(skuKey("  Ab-1 "), "ab-1");
  });
});
