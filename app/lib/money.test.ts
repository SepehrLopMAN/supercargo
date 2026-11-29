// Run: node --test app/lib/money.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { formatAmount, formatMoney, minorUnitDigits } from "./money.ts";

const money = (amount: string, currencyCode: string) => ({
  amount,
  currencyCode,
});

describe("minorUnitDigits", () => {
  test("follows the currency", () => {
    assert.equal(minorUnitDigits("USD"), 2);
    assert.equal(minorUnitDigits("AMD"), 2);
    assert.equal(minorUnitDigits("JPY"), 0);
    assert.equal(minorUnitDigits("KWD"), 3);
  });

  test("does not depend on the runtime's currency data", () => {
    // Intl reports 0 decimals for these; they are written with 2.
    for (const code of ["HUF", "IDR", "COP", "PKR"]) {
      assert.equal(minorUnitDigits(code), 2);
    }
    assert.equal(minorUnitDigits("jpy"), 0);
    assert.equal(minorUnitDigits(""), 2);
    assert.equal(minorUnitDigits("USDC"), 2);
  });
});

describe("formatMoney", () => {
  test("pads the amounts Shopify sends to the currency's decimals", () => {
    assert.equal(formatMoney(money("1.2", "AMD")), "1.20 AMD");
    assert.equal(formatMoney(money("2.0", "AMD")), "2.00 AMD");
    assert.equal(formatMoney(money("30.0", "AMD")), "30.00 AMD");
    assert.equal(formatMoney(money("0.45", "AMD")), "0.45 AMD");
    assert.equal(formatMoney(money("12", "USD")), "12.00 USD");
    assert.equal(formatMoney(money("1250.5", "HUF")), "1250.50 HUF");
    assert.equal(formatMoney(money("2.50", "GBP")), "2.50 GBP");
  });

  test("a currency without decimals shows none; one with three shows three", () => {
    assert.equal(formatMoney(money("1200.0", "JPY")), "1200 JPY");
    assert.equal(formatMoney(money("1200", "JPY")), "1200 JPY");
    assert.equal(formatMoney(money("1.5", "KWD")), "1.500 KWD");
  });

  test("never cuts digits that carry value", () => {
    assert.equal(formatMoney(money("0.455", "USD")), "0.455 USD");
    assert.equal(formatMoney(money("0.4550", "USD")), "0.455 USD");
    assert.equal(formatMoney(money("1.2300", "USD")), "1.23 USD");
    assert.equal(formatMoney(money("3.5", "JPY")), "3.5 JPY");
    assert.equal(
      formatMoney(money("123456789012345678.9", "USD")),
      "123456789012345678.90 USD",
    );
  });

  test("keeps the sign and a zero amount", () => {
    assert.equal(formatMoney(money("-3.5", "USD")), "-3.50 USD");
    assert.equal(formatMoney(money("0.0", "USD")), "0.00 USD");
    assert.equal(formatMoney(money("0", "JPY")), "0 JPY");
  });

  test("an amount that is not a plain decimal is shown as sent", () => {
    assert.equal(formatMoney(money("1e3", "USD")), "1e3 USD");
    assert.equal(formatMoney(money("", "USD")), " USD");
  });
});

describe("formatAmount", () => {
  test("is formatMoney without the currency code", () => {
    assert.equal(formatAmount(money("1.2", "AMD")), "1.20");
    assert.equal(formatAmount(money("-3.5", "EUR")), "-3.50");
    assert.equal(formatAmount(money("500.0", "JPY")), "500");
    assert.equal(formatAmount(money("0.455", "USD")), "0.455");
  });

  test("an amount that is not a plain decimal is returned as sent", () => {
    assert.equal(formatAmount(money("1e3", "USD")), "1e3");
  });
});
