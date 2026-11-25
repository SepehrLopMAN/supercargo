import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  detectCurrency,
  detectDecimalSeparator,
  parseAmount,
  parseInvoiceDate,
} from "./values.ts";

describe("parseAmount", () => {
  test("reads plain and formatted amounts with a decimal point", () => {
    const cases: [string, string | null][] = [
      ["12", "12"],
      ["12.50", "12.5"],
      ["1,234.50", "1234.5"],
      ["1,234,567.891", "1234567.891"],
      ["$12.00", "12"],
      ["US$ 12.00", "12"],
      ["12.00 EUR", "12"],
      ["EUR 12.00", "12"],
      ["€3.50", "3.5"],
      ["£ 1,000", "1000"],
      ["1'234.50", "1234.5"],
      ["1 234.50", "1234.5"],
      ["1\u202f234.50", "1234.5"],
      ["(5.00)", "-5"],
      ["-5.00", "-5"],
      ["5.00-", "-5"],
      ["-$5.00", "-5"],
      [".5", "0.5"],
      ["0.455", "0.455"],
      ["0", "0"],
      ["-0.00", "0"],
    ];
    for (const [text, expected] of cases)
      assert.equal(parseAmount(text), expected, text);
  });

  test("reads amounts with a decimal comma when told the document uses one", () => {
    assert.equal(parseAmount("1.234,50", ","), "1234.5");
    assert.equal(parseAmount("12,5", ","), "12.5");
    assert.equal(parseAmount("3,50 €", ","), "3.5");
    assert.equal(parseAmount("1.234", ","), "1234");
  });

  test("refuses text that is not exactly one number", () => {
    for (const text of [
      "",
      "  ",
      "abc",
      "12 pcs",
      "ABC12",
      "12/11/2026",
      "1.2.3",
      "12,34",
      "1,23,456.00",
      "--5",
      "1.2345678",
      "4 x 2.50",
      null,
      undefined,
    ]) {
      assert.equal(parseAmount(text), null, String(text));
    }
  });

  test("never goes through floating point", () => {
    assert.equal(parseAmount("0.1"), "0.1");
    assert.equal(parseAmount("9007199254740993.01"), "9007199254740993.01");
  });
});

describe("detectDecimalSeparator", () => {
  test("is a comma only when amounts end in a comma and two digits and none in a dot", () => {
    assert.equal(detectDecimalSeparator(["12,50", "Menge", "1.234,00"]), ",");
    assert.equal(detectDecimalSeparator(["12.50", "1,234.00"]), ".");
    assert.equal(detectDecimalSeparator(["12,50", "3.25"]), ".");
    assert.equal(detectDecimalSeparator(["1,234", "12"]), ".");
  });
});

describe("detectCurrency", () => {
  test("finds symbols and listed codes, not other three-letter words", () => {
    assert.equal(detectCurrency("Total €"), "EUR");
    assert.equal(detectCurrency("Amount (GBP)"), "GBP");
    assert.equal(detectCurrency("US$ 12"), "USD");
    assert.equal(detectCurrency("12.00 try"), "TRY");
    assert.equal(detectCurrency("$12.00"), null);
    assert.equal(detectCurrency("BOX of 12 PCS"), null);
  });
});

describe("parseInvoiceDate", () => {
  test("reads unambiguous formats", () => {
    const cases: [string, string][] = [
      ["2026-11-03", "2026-11-03"],
      ["03.11.2026", "2026-11-03"],
      ["3.11.26", "2026-11-03"],
      ["3 Nov 2026", "2026-11-03"],
      ["3rd November, 2026", "2026-11-03"],
      ["Nov 3, 2026", "2026-11-03"],
      ["September 30 2026", "2026-09-30"],
      ["25/11/2026", "2026-11-25"],
      ["11/25/2026", "2026-11-25"],
      ["05/05/2026", "2026-05-05"],
    ];
    for (const [text, iso] of cases) {
      assert.deepEqual(parseInvoiceDate(text), { kind: "date", iso }, text);
    }
  });

  test("does not guess between day-first and month-first", () => {
    assert.deepEqual(parseInvoiceDate("03/11/2026"), { kind: "ambiguous" });
  });

  test("refuses impossible dates and non-dates", () => {
    assert.deepEqual(parseInvoiceDate("2026-02-30"), { kind: "none" });
    assert.deepEqual(parseInvoiceDate("31.04.2026"), { kind: "none" });
    assert.deepEqual(parseInvoiceDate("INV-1001"), { kind: "none" });
  });
});
