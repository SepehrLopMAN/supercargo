// Run: node --test app/lib/decimal.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  add,
  compare,
  div,
  formatDecimal,
  fromInteger,
  halfUnit,
  mul,
  near,
  parseDecimal,
  sub,
} from "./decimal.ts";
import type { Decimal } from "./decimal.ts";

const d = (text: string): Decimal => {
  const value = parseDecimal(text);
  assert.notEqual(value, null, text);
  return value as Decimal;
};

describe("parseDecimal", () => {
  test("reads plain decimals", () => {
    assert.equal(formatDecimal(d("12")), "12");
    assert.equal(formatDecimal(d("12.50")), "12.5");
    assert.equal(formatDecimal(d("-0.455")), "-0.455");
    assert.equal(formatDecimal(d(".5")), "0.5");
    assert.equal(formatDecimal(d("+3.")), "3");
    assert.equal(formatDecimal(d(" 7.25 ")), "7.25");
  });

  test("drops thousands separators", () => {
    assert.equal(formatDecimal(d("1,234.50")), "1234.5");
    assert.equal(formatDecimal(d("12,345,678")), "12345678");
  });

  test("rejects anything else", () => {
    for (const bad of ["", "abc", "1.2.3", "1e5", "1,2", "12 USD", "0.1234567", "--1"]) {
      assert.equal(parseDecimal(bad), null, bad);
    }
    assert.equal(parseDecimal(null), null);
    assert.equal(parseDecimal(undefined), null);
  });
});

describe("arithmetic", () => {
  test("is exact where floating point is not", () => {
    assert.equal(formatDecimal(add(d("0.1"), d("0.2"))), "0.3");
    assert.equal(formatDecimal(mul(fromInteger(3), d("2.55"))), "7.65");
    assert.equal(formatDecimal(sub(d("1"), d("0.99"))), "0.01");
  });

  test("rounds products and quotients half away from zero", () => {
    assert.equal(formatDecimal(mul(d("0.000001"), d("0.5"))), "0.000001");
    assert.equal(formatDecimal(mul(d("-0.000001"), d("0.5"))), "-0.000001");
    assert.equal(formatDecimal(div(d("10"), d("3"))), "3.333333");
    assert.equal(formatDecimal(div(d("20"), d("3"))), "6.666667");
    assert.equal(formatDecimal(div(d("-20"), d("3"))), "-6.666667");
    assert.equal(formatDecimal(div(d("7.65"), d("3"))), "2.55");
  });

  test("refuses to divide by zero", () => {
    assert.throws(() => div(d("1"), d("0")), RangeError);
  });

  test("compares and checks nearness", () => {
    assert.equal(compare(d("1.5"), d("1.50")), 0);
    assert.equal(compare(d("1.4"), d("1.5")), -1);
    assert.equal(compare(d("2"), d("1.999")), 1);
    assert.equal(near(d("1.004"), d("1"), halfUnit(2)), true);
    assert.equal(near(d("1.005"), d("1"), halfUnit(2)), true);
    assert.equal(near(d("1.006"), d("1"), halfUnit(2)), false);
  });

  test("half a unit follows the number of digits", () => {
    assert.equal(formatDecimal(halfUnit(0)), "0.5");
    assert.equal(formatDecimal(halfUnit(2)), "0.005");
    assert.equal(formatDecimal(halfUnit(3)), "0.0005");
    assert.throws(() => halfUnit(-1), RangeError);
  });

  test("fromInteger rejects fractions", () => {
    assert.throws(() => fromInteger(1.5), RangeError);
  });
});
