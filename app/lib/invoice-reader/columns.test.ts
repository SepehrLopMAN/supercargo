import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  findHeaderRow,
  headerLabelField,
  headerMapping,
  labelField,
  normaliseLabel,
} from "./columns.ts";

describe("normaliseLabel", () => {
  test("lower-cases, drops accents and punctuation", () => {
    assert.equal(normaliseLabel("Unit Price (EUR)"), "unit price eur");
    assert.equal(normaliseLabel("Quantité"), "quantite");
    assert.equal(normaliseLabel("AÇIKLAMA"), "aciklama");
  });
});

describe("labelField", () => {
  test("prefers the longest matching label", () => {
    assert.equal(labelField("Unit Price")?.field, "unitPrice");
    assert.equal(labelField("Item Code")?.field, "supplierSku");
    assert.equal(labelField("Item")?.field, "description");
    assert.equal(labelField("Qty Shipped")?.field, "quantity");
    assert.equal(labelField("Amount (EUR)")?.field, "lineTotal");
    assert.equal(labelField("Einzelpreis")?.field, "unitPrice");
    assert.equal(labelField("Notes"), null);
  });
});

describe("headerMapping", () => {
  test("maps each field to one column", () => {
    assert.deepEqual(
      headerMapping([
        "Item Code",
        "Description",
        "Qty",
        "Unit Price",
        "Amount",
      ]),
      {
        supplierSku: 0,
        description: 1,
        quantity: 2,
        unitPrice: 3,
        lineTotal: 4,
      },
    );
  });

  test("takes the shipped quantity over the ordered one", () => {
    const mapping = headerMapping([
      "Description",
      "Qty Ordered",
      "Qty Shipped",
      "Price",
    ]);
    assert.equal(mapping?.quantity, 2);
  });

  test("needs an amount column and a description or SKU", () => {
    assert.equal(headerMapping(["Description", "Notes"]), null);
    assert.equal(headerMapping(["Qty", "Price"]), null);
    assert.equal(headerMapping(["Invoice", "INV-1"]), null);
  });
});

describe("findHeaderRow", () => {
  test("skips the rows above the table", () => {
    const rows = [
      ["Synthetic Supplier A"],
      ["Invoice No", "INV-1001"],
      [],
      ["SKU", "Description", "Qty", "Price", "Total"],
    ];
    assert.equal(findHeaderRow(rows)?.row, 3);
  });
});

describe("headerLabelField", () => {
  test("names the invoice's own fields", () => {
    const cases: [string, string | null][] = [
      ["Invoice No", "invoiceNumber"],
      ["Invoice #", "invoiceNumber"],
      ["Rechnung Nr.", "invoiceNumber"],
      ["Invoice", "invoiceNumber"],
      ["Invoice Date", "invoiceDate"],
      ["Date", "invoiceDate"],
      ["Subtotal", "subtotal"],
      ["Sub-total", "subtotal"],
      ["Total excl. VAT", "subtotal"],
      ["VAT 20%", "tax"],
      ["Total VAT", "tax"],
      ["Shipping & Handling", "shipping"],
      ["Freight", "shipping"],
      ["Total", "total"],
      ["Total incl. VAT", "total"],
      ["Amount Due", "total"],
      ["Invoice processing", null],
      ["Glass jar", null],
    ];
    for (const [text, field] of cases)
      assert.equal(headerLabelField(text), field, text);
  });
});
