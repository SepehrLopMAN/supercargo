// End to end on synthetic files, with the real libraries: pdf.js for PDFs and Tesseract for
// OCR. Every network entry point is replaced by one that fails the test, to show the reader
// works offline.
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { after, before, describe, test } from "node:test";
import { strToU8 } from "fflate";
import { localInvoiceReader } from "./local.ts";
import type { OcrEngine } from "./ocr.ts";
import {
  csvOf,
  imagePdf,
  SAMPLE,
  sampleGray,
  sampleJpeg,
  samplePdfItems,
  samplePng,
  sampleRows,
  textPdf,
  xlsxOf,
} from "./test-fixtures.ts";
import type { ReadResult } from "./types.ts";

const networkCalls: string[] = [];
const originals = {
  fetch: globalThis.fetch,
  httpRequest: http.request,
  httpGet: http.get,
  httpsRequest: https.request,
  httpsGet: https.get,
};

before(() => {
  const refuse = (name: string) => () => {
    networkCalls.push(name);
    throw new Error(`Network access in a reader test: ${name}`);
  };
  globalThis.fetch = refuse("fetch") as typeof fetch;
  http.request = refuse("http.request") as typeof http.request;
  http.get = refuse("http.get") as typeof http.get;
  https.request = refuse("https.request") as typeof https.request;
  https.get = refuse("https.get") as typeof https.get;
});

after(() => {
  globalThis.fetch = originals.fetch;
  http.request = originals.httpRequest;
  http.get = originals.httpGet;
  https.request = originals.httpsRequest;
  https.get = originals.httpsGet;
  assert.deepEqual(networkCalls, []);
});

/** The sample's values as the reader returns them (plain decimals). */
const EXPECTED_LINES = [
  {
    supplierSku: "GJ-250",
    description: "Glass jar 250ml",
    quantity: "12",
    unitPrice: "2.55",
    lineTotal: "30.6",
  },
  {
    supplierSku: "LID-63",
    description: "Metal lid 63mm",
    quantity: "24",
    unitPrice: "0.4",
    lineTotal: "9.6",
  },
  {
    supplierSku: "LBL-01",
    description: "Paper label roll",
    quantity: "2",
    unitPrice: "7.5",
    lineTotal: "15",
  },
];

function assertSample(
  result: ReadResult,
  descriptions = EXPECTED_LINES.map((l) => l.description),
) {
  assert.deepEqual(
    result.lines.map((l) => l.values),
    EXPECTED_LINES.map((line, i) => ({
      ...line,
      description: descriptions[i],
    })),
  );
  assert.equal(result.header.values.invoiceNumber, SAMPLE.number);
  assert.equal(result.header.values.invoiceDate, SAMPLE.date);
  assert.equal(result.header.values.currency, "EUR");
  assert.equal(result.header.values.subtotal, "55.2");
  assert.equal(result.header.values.tax, "11.04");
  assert.equal(result.header.values.shipping, "5");
  assert.equal(result.header.values.total, "71.24");
}

const noOcr: OcrEngine = {
  recognize() {
    throw new Error("OCR should not run");
  },
};

describe("localInvoiceReader: spreadsheets", () => {
  const reader = localInvoiceReader({ ocr: noOcr });

  test("reads a CSV file", async () => {
    const result = await reader.read({
      bytes: strToU8(csvOf(sampleRows())),
      kind: "csv",
    });
    assert.equal(result.method, "csv");
    assertSample(result);
    assert.deepEqual(result.warnings, []);
  });

  test("reads a semicolon CSV with decimal commas", async () => {
    const rows = sampleRows().map((row) =>
      row.map((cell) => cell.replace(/^(\d+)\.(\d+)$/, "$1,$2")),
    );
    const result = await reader.read({
      bytes: strToU8(csvOf(rows, ";")),
      kind: "csv",
    });
    assertSample(result);
  });

  test("reads an XLSX file", async () => {
    const result = await reader.read({
      bytes: xlsxOf(sampleRows()),
      kind: "xlsx",
    });
    assert.equal(result.method, "xlsx");
    assertSample(result);
  });

  test("applies the merchant's column choice", async () => {
    const result = await reader.read(
      { bytes: strToU8(csvOf(sampleRows())), kind: "csv" },
      { columns: { supplierSku: 1, description: 0 } },
    );
    assert.equal(result.lines[0].values.supplierSku, "Glass jar 250ml");
    assert.equal(result.lines[0].values.description, "GJ-250");
  });

  test("falls back to manual entry for empty or broken files", async () => {
    for (const file of [
      { bytes: new Uint8Array(), kind: "csv" as const },
      { bytes: strToU8("\n\n,,\n"), kind: "csv" as const },
      { bytes: strToU8("not a zip"), kind: "xlsx" as const },
    ]) {
      const result = await reader.read(file);
      assert.equal(result.method, "none");
      assert.deepEqual(result.lines, []);
      assert.ok(result.warnings.length > 0);
    }
  });
});

describe("localInvoiceReader: PDF text layer", () => {
  const reader = localInvoiceReader({ ocr: noOcr });

  test("reads the table by position and joins a wrapped description", async () => {
    const result = await reader.read({
      bytes: textPdf(samplePdfItems()),
      kind: "pdf",
    });
    assert.equal(result.method, "pdf_text");
    assertSample(result, [
      "Glass jar 250ml (clear, food safe)",
      "Metal lid 63mm",
      "Paper label roll",
    ]);
    assert.ok(result.lines.every((line) => line.confidence.quantity >= 80));
  });

  test("falls back to manual entry for a damaged PDF", async () => {
    const result = await reader.read({
      bytes: strToU8("%PDF-1.4\nbroken"),
      kind: "pdf",
    });
    assert.equal(result.method, "none");
    assert.equal(result.warnings[0].code, "unreadable_file");
  });
});

describe("localInvoiceReader: OCR", () => {
  const reader = localInvoiceReader();

  test("reads a PNG image", { timeout: 60_000 }, async () => {
    const result = await reader.read({ bytes: await samplePng(), kind: "png" });
    assert.equal(result.method, "ocr");
    assertSample(result);
  });

  test("reads a JPEG image", { timeout: 60_000 }, async () => {
    const result = await reader.read({
      bytes: await sampleJpeg(),
      kind: "jpeg",
    });
    assertSample(result);
  });

  test(
    "reads a scanned PDF by rendering it for OCR",
    { timeout: 90_000 },
    async () => {
      const { gray, width, height } = await sampleGray();
      const result = await reader.read({
        bytes: imagePdf(gray, width, height),
        kind: "pdf",
      });
      assert.equal(result.method, "ocr");
      assert.equal(result.warnings[0].code, "scanned_document");
      assertSample(result);
    },
  );

  test("falls back to manual entry when OCR fails on a scanned PDF", async () => {
    const { gray, width, height } = await sampleGray();
    const failing: OcrEngine = {
      recognize: () => Promise.reject(new Error("OCR worker crashed")),
    };
    const result = await localInvoiceReader({ ocr: failing }).read({
      bytes: imagePdf(gray, width, height),
      kind: "pdf",
    });
    assert.equal(result.method, "none");
    assert.equal(result.warnings[0].code, "unreadable_file");
  });

  test("refuses an image header that is not an image", async () => {
    const result = await reader.read({
      bytes: new Uint8Array(40),
      kind: "png",
    });
    assert.equal(result.method, "none");
    assert.equal(result.warnings[0].code, "unreadable_file");
  });

  test("refuses an image too large to run OCR on, before reading it", async () => {
    const header = new Uint8Array(24);
    header.set(
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13],
      0,
    );
    header.set(strToU8("IHDR"), 12);
    header.set([0, 0, 0x4e, 0x20, 0, 0, 0x4e, 0x20], 16); // 20000 × 20000
    const result = await localInvoiceReader({ ocr: noOcr }).read({
      bytes: header,
      kind: "png",
    });
    assert.equal(result.method, "none");
    assert.match(result.warnings[0].message, /too large/);
  });
});
