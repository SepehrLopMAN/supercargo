import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { emptyHeader, emptyLine } from "../invoice-reader/types.ts";
import type { ReadResult } from "../invoice-reader/types.ts";
import type { ExpectedHeader, ExpectedLine } from "./invoices.ts";
import { addOutcome, emptyCounts, outcome, scoreResult } from "./score.ts";

const HEADER: ExpectedHeader = {
  invoiceNumber: "INV-1",
  invoiceDate: "2026-01-02",
  currency: "EUR",
  subtotal: "20.00",
  tax: null,
  shipping: null,
  total: "20.00",
};
const LINES: ExpectedLine[] = [
  {
    description: "Blue widget",
    supplierSku: "BW-1",
    quantity: "2",
    unitPrice: "5.00",
    lineTotal: "10.00",
  },
  {
    description: "Red widget",
    supplierSku: null,
    quantity: "1",
    unitPrice: "10.00",
    lineTotal: "10.00",
  },
];

function result(
  header: Partial<ExpectedHeader>,
  lines: Partial<ExpectedLine>[],
): ReadResult {
  const h = emptyHeader();
  Object.assign(h.values, header);
  return {
    method: "csv",
    header: h,
    lines: lines.map((values) => {
      const line = emptyLine();
      Object.assign(line.values, values);
      return line;
    }),
    columns: null,
    warnings: [],
  };
}

describe("outcome", () => {
  test("compares amounts by value, not by spelling", () => {
    assert.equal(outcome("total", "55.20", "55.2"), "correct");
    assert.equal(outcome("quantity", "12", "12.000"), "correct");
    assert.equal(outcome("total", "55.20", "55.21"), "wrong");
    assert.equal(outcome("total", "55.20", "abc"), "wrong");
  });

  test("compares text with spaces collapsed, but case matters", () => {
    assert.equal(
      outcome("description", "Glass  jar", " Glass jar "),
      "correct",
    );
    assert.equal(outcome("description", "Glass jar", "glass jar"), "wrong");
  });

  test("tells missing, absent and invented values apart", () => {
    assert.equal(outcome("tax", "1.00", null), "missing");
    assert.equal(outcome("tax", "1.00", "  "), "missing");
    assert.equal(outcome("tax", null, null), "absent");
    assert.equal(outcome("tax", null, "1.00"), "wrong");
  });
});

describe("addOutcome", () => {
  test("a value the invoice doesn't have counts as found and wrong, not expected", () => {
    const counts = emptyCounts();
    addOutcome(counts, "wrong", null);
    addOutcome(counts, "wrong", "2");
    addOutcome(counts, "missing", "3");
    addOutcome(counts, "correct", "4");
    addOutcome(counts, "absent", null);
    assert.deepEqual(counts, {
      expected: 3,
      found: 3,
      correct: 1,
      wrong: 2,
      missing: 1,
    });
  });
});

describe("scoreResult", () => {
  test("a perfect read scores every value and line correct", () => {
    const score = scoreResult(result(HEADER, LINES), {
      header: HEADER,
      lines: LINES,
    });
    assert.equal(score.fields.expected, 5 + 5 + 4);
    assert.equal(score.fields.correct, score.fields.expected);
    assert.equal(score.correctLines, 2);
    assert.equal(score.header.tax, "absent");
  });

  test("a missed line counts all its values as missing", () => {
    const score = scoreResult(result(HEADER, [LINES[0]]), {
      header: HEADER,
      lines: LINES,
    });
    assert.equal(score.correctLines, 1);
    assert.equal(score.readLines, 1);
    assert.equal(score.fields.missing, 4);
    assert.equal(score.lineFields.description.missing, 1);
  });

  test("an extra line counts as wrong values and a wrong header value is counted", () => {
    const score = scoreResult(
      result({ ...HEADER, total: "21.00", tax: "1.00" }, [
        ...LINES,
        { description: "Freight", lineTotal: "5.00" },
      ]),
      { header: HEADER, lines: LINES },
    );
    assert.equal(score.header.total, "wrong");
    assert.equal(score.header.tax, "wrong");
    assert.equal(score.correctLines, 2);
    assert.equal(score.lineFields.description.wrong, 1);
    assert.equal(score.lineFields.description.expected, 2);
    assert.equal(score.fields.wrong, 4);
  });

  test("a line with one wrong value is not correct", () => {
    const score = scoreResult(
      result(HEADER, [{ ...LINES[0], unitPrice: "5.50" }, LINES[1]]),
      { header: HEADER, lines: LINES },
    );
    assert.equal(score.correctLines, 1);
    assert.equal(score.lineFields.unitPrice.wrong, 1);
  });
});
