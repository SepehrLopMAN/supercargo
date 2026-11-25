import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { fakeInvoiceReader } from "./fake.ts";
import { toInvoiceInput } from "./to-invoice-input.ts";
import { emptyHeader, emptyLine } from "./types.ts";
import type { ReadResult } from "./types.ts";

function fixedResult(): ReadResult {
  const line = emptyLine();
  line.values = {
    description: "Glass jar",
    supplierSku: "GJ-1",
    quantity: "2",
    unitPrice: "1.5",
    lineTotal: "3",
  };
  const header = emptyHeader();
  header.values.currency = "EUR";
  header.values.total = "3";
  return { method: "csv", header, lines: [line], columns: null, warnings: [] };
}

describe("fakeInvoiceReader", () => {
  test("returns its fixed result and records the calls", async () => {
    const reader = fakeInvoiceReader(fixedResult());
    const file = { bytes: new Uint8Array([1]), kind: "csv" as const };
    const first = await reader.read(file);
    first.lines[0].values.quantity = "99";
    const second = await reader.read(file, { columns: { description: 1 } });
    assert.equal(second.lines[0].values.quantity, "2");
    assert.equal(reader.calls.length, 2);
    assert.deepEqual(reader.calls[1].options, { columns: { description: 1 } });
  });

  test("can compute the result from the file", async () => {
    const reader = fakeInvoiceReader((file) => ({
      ...fixedResult(),
      method: file.kind === "pdf" ? "pdf_text" : "csv",
    }));
    assert.equal(
      (await reader.read({ bytes: new Uint8Array(), kind: "pdf" })).method,
      "pdf_text",
    );
  });
});

describe("toInvoiceInput", () => {
  test("gives match() the values read, with stable line ids", () => {
    assert.deepEqual(toInvoiceInput(fixedResult()), {
      currency: "EUR",
      subtotal: null,
      tax: null,
      shipping: null,
      total: "3",
      lines: [
        {
          id: "line-1",
          description: "Glass jar",
          supplierSku: "GJ-1",
          quantity: "2",
          unitPrice: "1.5",
          lineTotal: "3",
        },
      ],
    });
  });
});
