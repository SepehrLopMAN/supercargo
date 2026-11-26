import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { strFromU8 } from "fflate";
import { add, compare, mul, parseDecimal } from "../decimal.ts";
import type { Decimal } from "../decimal.ts";
import { accuracyFixtures, formatAmount, formatDate } from "./fixtures.ts";
import { INVOICES } from "./invoices.ts";

function d(text: string): Decimal {
  const value = parseDecimal(text);
  assert.ok(value !== null, text);
  return value;
}

describe("synthetic invoices", () => {
  for (const invoice of INVOICES) {
    test(`${invoice.id} adds up`, () => {
      for (const line of invoice.lines) {
        assert.equal(
          compare(mul(d(line.quantity), d(line.unitPrice)), d(line.lineTotal)),
          0,
          line.description,
        );
      }
      const lines = add(...invoice.lines.map((l) => d(l.lineTotal)));
      assert.equal(compare(lines, d(invoice.subtotal)), 0);
      const total = add(
        d(invoice.subtotal),
        d(invoice.tax ?? "0"),
        d(invoice.shipping ?? "0"),
      );
      assert.equal(compare(total, d(invoice.total)), 0);
    });
  }
});

describe("formatting", () => {
  test("amounts", () => {
    assert.equal(
      formatAmount("2706.00", { decimal: ".", thousands: true }),
      "2,706.00",
    );
    assert.equal(
      formatAmount("2706.00", { decimal: ",", thousands: true }),
      "2.706,00",
    );
    assert.equal(
      formatAmount("16.90", { decimal: ",", thousands: false }),
      "16,90",
    );
    assert.equal(
      formatAmount("1234567", { decimal: ".", thousands: true, symbol: "$" }),
      "$1,234,567",
    );
  });

  test("dates", () => {
    assert.equal(formatDate("2026-11-03", "iso"), "2026-11-03");
    assert.equal(formatDate("2026-11-03", "dotted"), "03.11.2026");
    assert.equal(formatDate("2026-11-03", "day-month-name"), "3 Nov 2026");
    assert.equal(formatDate("2026-11-03", "month-name-day"), "Nov 3, 2026");
    assert.equal(formatDate("2026-11-03", "us-slash"), "11/03/2026");
  });
});

describe("accuracyFixtures", () => {
  const fixtures = accuracyFixtures();

  test("ids are unique and every kind of file is covered", () => {
    assert.equal(new Set(fixtures.map((f) => f.id)).size, fixtures.length);
    assert.deepEqual([...new Set(fixtures.map((f) => f.kind))].sort(), [
      "csv",
      "jpeg",
      "pdf",
      "png",
      "xlsx",
    ]);
  });

  test("a layout without a SKU column expects no SKU", () => {
    const noSku = fixtures.find((f) => f.id === "pdf-no-sku-thousands");
    assert.ok(noSku);
    assert.ok(noSku.expected.lines.every((l) => l.supplierSku === null));
  });

  test("the CSV file holds the answers in the format it imitates", async () => {
    const fixture = fixtures.find(
      (f) => f.id === "csv-semicolon-decimal-comma",
    );
    assert.ok(fixture);
    const text = strFromU8(await fixture.build());
    assert.match(text, /ESP-1;Espresso blend 1kg;20;"16,90";"338,00"/);
    assert.equal(fixture.expected.lines[0].unitPrice, "16.90");
  });

  test("text fixtures build as their file type", async () => {
    for (const fixture of fixtures.filter(
      (f) => f.kind !== "png" && f.kind !== "jpeg",
    )) {
      const bytes = await fixture.build();
      const head = strFromU8(bytes.slice(0, 4));
      if (fixture.kind === "pdf") assert.equal(head, "%PDF", fixture.id);
      if (fixture.kind === "xlsx")
        assert.equal(head.slice(0, 2), "PK", fixture.id);
    }
  });
});
