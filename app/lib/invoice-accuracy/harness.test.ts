import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { emptyHeader, emptyLine } from "../invoice-reader/types.ts";
import type { InvoiceReader, ReadResult } from "../invoice-reader/types.ts";
import type { Fixture } from "./fixtures.ts";
import {
  compareWithBaseline,
  formatReport,
  parseBaseline,
  percent,
  runAccuracy,
  toBaseline,
} from "./harness.ts";
import type { AccuracyReport } from "./harness.ts";

function fixture(id: string, total: string): Fixture {
  return {
    id,
    layout: `Layout ${id}`,
    kind: "csv",
    build: async () => new TextEncoder().encode(id),
    expected: {
      header: {
        invoiceNumber: id,
        invoiceDate: null,
        currency: null,
        subtotal: null,
        tax: null,
        shipping: null,
        total,
      },
      lines: [
        {
          description: "Widget",
          supplierSku: null,
          quantity: "1",
          unitPrice: total,
          lineTotal: total,
        },
      ],
    },
  };
}

/** Reads the file's text as the invoice number and always returns total 10 on one line. */
const reader: InvoiceReader = {
  async read(file): Promise<ReadResult> {
    const header = emptyHeader();
    header.values.invoiceNumber = new TextDecoder().decode(file.bytes);
    header.values.total = "10";
    const line = emptyLine();
    Object.assign(line.values, {
      description: "Widget",
      quantity: "1",
      unitPrice: "10",
      lineTotal: "10",
    });
    return {
      method: "csv",
      header,
      lines: [line],
      columns: null,
      warnings: [],
    };
  },
};

async function report(): Promise<AccuracyReport> {
  let clock = 0;
  return runAccuracy(
    { name: "fake", reader, costPerInvoice: "0.01" },
    [fixture("a", "10.00"), fixture("b", "12.00")],
    () => (clock += 50),
  );
}

describe("runAccuracy", () => {
  test("totals per fixture and per field, with time per invoice", async () => {
    const r = await report();
    assert.equal(r.fixtures.length, 2);
    assert.equal(r.fixtures[0].score.fields.correct, 6);
    assert.equal(r.fixtures[1].score.fields.correct, 3);
    assert.equal(r.fixtures[1].score.fields.wrong, 3);
    assert.deepEqual(r.header.total, {
      expected: 2,
      found: 2,
      correct: 1,
      wrong: 1,
      missing: 0,
    });
    assert.equal(r.lineFields.unitPrice.wrong, 1);
    assert.equal(r.correctLines, 1);
    assert.equal(r.expectedLines, 2);
    assert.equal(r.fixtures[0].milliseconds, 50);
    assert.equal(r.totalMilliseconds, 100);
  });
});

describe("baseline", () => {
  test("holds against itself and round-trips through JSON", async () => {
    const r = await report();
    const baseline = parseBaseline(JSON.parse(JSON.stringify(toBaseline(r))));
    assert.deepEqual(compareWithBaseline(r, baseline), []);
  });

  test("reports fewer correct values, more wrong ones and fewer correct lines", async () => {
    const r = await report();
    const baseline = toBaseline(r);
    baseline.fixtures.b = {
      ...baseline.fixtures.b,
      correctFields: 6,
      wrongFields: 0,
      correctLines: 1,
    };
    assert.deepEqual(compareWithBaseline(r, baseline), [
      "b: 3 values correct, baseline 6",
      "b: 3 values wrong, baseline 0",
      "b: 0 lines correct, baseline 1",
    ]);
  });

  test("better than the baseline passes", async () => {
    const r = await report();
    const baseline = toBaseline(r);
    baseline.fixtures.a = { ...baseline.fixtures.a, correctFields: 1 };
    assert.deepEqual(compareWithBaseline(r, baseline), []);
  });

  test("asks for an update when fixtures are added, removed or changed", async () => {
    const r = await report();
    const baseline = toBaseline(r);
    baseline.fixtures.gone = { ...baseline.fixtures.a };
    baseline.fixtures.a = { ...baseline.fixtures.a, expectedFields: 99 };
    delete baseline.fixtures.b;
    assert.deepEqual(compareWithBaseline(r, baseline), [
      "a: the fixture changed; update the baseline",
      "gone: in the baseline but not run",
      "b: not in the baseline; update it",
    ]);
  });

  test("a baseline for another reader does not hold", async () => {
    const r = await report();
    const problems = compareWithBaseline(r, {
      ...toBaseline(r),
      reader: "other",
    });
    assert.deepEqual(problems, ["the baseline is for other, not fake"]);
  });

  test("rejects a malformed baseline file", () => {
    assert.throws(() => parseBaseline(null));
    assert.throws(() => parseBaseline([]));
    assert.throws(() => parseBaseline({ reader: "x" }));
    assert.throws(() =>
      parseBaseline({ reader: "x", fixtures: { a: { correctFields: -1 } } }),
    );
    assert.throws(() =>
      parseBaseline({
        reader: "x",
        fixtures: {
          a: {
            correctFields: 1.5,
            expectedFields: 2,
            wrongFields: 0,
            correctLines: 0,
            expectedLines: 1,
          },
        },
      }),
    );
  });
});

describe("formatReport", () => {
  test("states counts, accuracy, time and cost", async () => {
    const text = formatReport(await report());
    assert.match(text, /cost per invoice: \$0\.01/);
    assert.match(text, /Values correct: 9 of 12 \(75%\), wrong: 3, missing: 0/);
    assert.match(text, /Average time per invoice: 50 ms/);
    assert.match(
      text,
      /\| b \| Layout b \| csv \| 3\/6 \| 3 \| 0 \| 0\/1 \| 50 \|/,
    );
    assert.match(text, /\| total \| 2 \| 2 \| 1 \| 1 \| 0 \| 50% \|/);
  });

  test("percent rounds down and handles nothing expected", () => {
    assert.equal(percent(2, 3), "66.6%");
    assert.equal(percent(0, 0), "n/a");
  });
});
