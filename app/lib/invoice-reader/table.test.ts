import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { cellLabel, cellsOf, readTable, validColumns } from "./table.ts";
import type { Cell } from "./table.ts";
import { SAMPLE, sampleRows } from "./test-fixtures.ts";

describe("cellLabel", () => {
  test("splits a label from the value in the same cell", () => {
    assert.deepEqual(cellLabel("Invoice No: INV-1"), {
      field: "invoiceNumber",
      rest: "INV-1",
    });
    assert.deepEqual(cellLabel("Invoice # 1001"), {
      field: "invoiceNumber",
      rest: "1001",
    });
    assert.deepEqual(cellLabel("Total 130.00"), {
      field: "total",
      rest: "130.00",
    });
    assert.deepEqual(cellLabel("Total"), { field: "total", rest: "" });
    assert.equal(cellLabel("Glass jar"), null);
  });
});

describe("readTable", () => {
  test("reads header fields, lines and totals of the sample", () => {
    const result = readTable(cellsOf(sampleRows()));
    assert.equal(result.header.values.invoiceNumber, SAMPLE.number);
    assert.equal(result.header.values.invoiceDate, SAMPLE.date);
    assert.equal(result.header.values.currency, "EUR");
    assert.equal(result.header.values.subtotal, "55.2");
    assert.equal(result.header.values.tax, "11.04");
    assert.equal(result.header.values.shipping, "5");
    assert.equal(result.header.values.total, "71.24");
    assert.deepEqual(
      result.lines.map((l) => l.values),
      [
        {
          description: "Glass jar 250ml",
          supplierSku: "GJ-250",
          quantity: "12",
          unitPrice: "2.55",
          lineTotal: "30.6",
        },
        {
          description: "Metal lid 63mm",
          supplierSku: "LID-63",
          quantity: "24",
          unitPrice: "0.4",
          lineTotal: "9.6",
        },
        {
          description: "Paper label roll",
          supplierSku: "LBL-01",
          quantity: "2",
          unitPrice: "7.5",
          lineTotal: "15",
        },
      ],
    );
    assert.equal(result.lines[0].confidence.quantity, 100);
    assert.deepEqual(result.columns?.mapping, {
      supplierSku: 0,
      description: 1,
      quantity: 2,
      unitPrice: 3,
      lineTotal: 4,
    });
    assert.deepEqual(result.warnings, []);
  });

  test("leaves a value it cannot read empty, with no confidence", () => {
    const result = readTable(
      cellsOf([
        ["Description", "Qty", "Price"],
        ["Glass jar", "12 pcs", "2.55"],
      ]),
    );
    assert.equal(result.lines[0].values.quantity, null);
    assert.equal(result.lines[0].confidence.quantity, 0);
    assert.equal(result.lines[0].values.unitPrice, "2.55");
  });

  test("reads a document with decimal commas", () => {
    const result = readTable(
      cellsOf([
        ["Artikelnummer", "Bezeichnung", "Menge", "Einzelpreis", "Gesamt"],
        ["GJ-250", "Glas 250ml", "1.200", "2,55", "3.060,00"],
        ["", "", "", "Zwischensumme", "3.060,00"],
        ["", "", "", "MwSt 19%", "581,40"],
        ["", "", "", "Gesamtbetrag", "3.641,40"],
      ]),
    );
    assert.deepEqual(result.lines[0].values, {
      description: "Glas 250ml",
      supplierSku: "GJ-250",
      quantity: "1200",
      unitPrice: "2.55",
      lineTotal: "3060",
    });
    assert.equal(result.header.values.subtotal, "3060");
    assert.equal(result.header.values.tax, "581.4");
    assert.equal(result.header.values.total, "3641.4");
  });

  test("a charge line with a quantity stays a line, a totals row ends the table", () => {
    const result = readTable(
      cellsOf([
        ["Description", "Qty", "Price", "Total"],
        ["Freight", "1", "25.00", "25.00"],
        ["Total", "", "", "25.00"],
        ["Glass jar", "1", "2.00", "2.00"],
      ]),
    );
    assert.equal(result.lines.length, 1);
    assert.equal(result.lines[0].values.description, "Freight");
    assert.equal(result.header.values.total, "25");
  });

  test("reports rows that are not lines, and joins wrapped descriptions only when asked", () => {
    const rows = cellsOf([
      ["Description", "Qty", "Price"],
      ["Glass jar", "2", "1.00"],
      ["(clear)", "", ""],
    ]);
    const plain = readTable(rows);
    assert.equal(plain.lines[0].values.description, "Glass jar");
    assert.equal(plain.warnings[0]?.code, "rows_skipped");
    const joined = readTable(rows, { joinWrappedDescriptions: true });
    assert.equal(joined.lines[0].values.description, "Glass jar (clear)");
    assert.deepEqual(joined.warnings, []);
  });

  test("uses the merchant's columns over the detected ones", () => {
    const rows = cellsOf([
      ["Description", "Qty", "Price", "Our ref"],
      ["Glass jar", "2", "1.00", "X-9"],
    ]);
    const result = readTable(rows, { columns: { supplierSku: 3 } });
    assert.equal(result.lines[0].values.supplierSku, "X-9");
    assert.equal(result.columns?.mapping.supplierSku, 3);
  });

  test("drops column choices that are not a field and a column number", () => {
    assert.deepEqual(
      validColumns({
        description: 1,
        quantity: -1,
        unitPrice: 2.5,
        lineTotal: "3",
        other: 4,
        supplierSku: 500,
      }),
      { description: 1 },
    );
    assert.deepEqual(validColumns(null), {});
    assert.deepEqual(validColumns("x"), {});
  });

  test("reads with the merchant's columns when no header was found", () => {
    const result = readTable(cellsOf([["Glass jar", "2", "1.00"]]), {
      columns: { description: 0, quantity: 1, unitPrice: 2 },
    });
    assert.equal(result.lines.length, 1);
    assert.equal(result.lines[0].values.quantity, "2");
  });

  test("warns when there is no table, and never invents lines", () => {
    const result = readTable(
      cellsOf([["Thank you for your order"], ["12", "3.00"]]),
    );
    assert.deepEqual(result.lines, []);
    assert.equal(result.columns, null);
    assert.equal(result.warnings[0].code, "no_table_found");
  });

  test("does not guess an ambiguous date", () => {
    const result = readTable(
      cellsOf([
        ["Date", "03/11/2026"],
        ["Description", "Qty"],
        ["Jar", "1"],
      ]),
    );
    assert.equal(result.header.values.invoiceDate, null);
    assert.ok(result.warnings.some((w) => w.code === "ambiguous_date"));
  });

  test("does not take a currency from a description", () => {
    const result = readTable(
      cellsOf([
        ["Description", "Qty", "Price"],
        ["CAD drawing set", "1", "10.00"],
      ]),
    );
    assert.equal(result.header.values.currency, null);
  });

  test("flags values read with low confidence", () => {
    const rows: Cell[][] = [
      [
        { text: "Description", confidence: 95 },
        { text: "Qty", confidence: 95 },
      ],
      [
        { text: "Jar", confidence: 95 },
        { text: "7", confidence: 41 },
      ],
    ];
    const result = readTable(rows);
    assert.equal(result.lines[0].confidence.quantity, 41);
    assert.ok(result.warnings.some((w) => w.code === "low_confidence"));
  });
});
