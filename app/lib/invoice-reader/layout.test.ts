import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { groupRows, layoutRows, rowCells } from "./layout.ts";
import type { TextItem } from "./layout.ts";

function word(text: string, x: number, y: number, confidence = 95): TextItem {
  return { text, x, y, width: text.length * 6, height: 10, confidence };
}

describe("groupRows", () => {
  test("puts words with close vertical centres on one row, left to right", () => {
    const rows = groupRows([
      word("b", 50, 102),
      word("a", 10, 100),
      word("c", 10, 130),
    ]);
    assert.deepEqual(
      rows.map((row) => row.map((w) => w.text)),
      [["a", "b"], ["c"]],
    );
  });

  test("drops blank items", () => {
    assert.deepEqual(
      groupRows([word(" ", 0, 0), { ...word("x", 0, 0), height: 0 }]),
      [],
    );
  });
});

describe("rowCells", () => {
  test("joins words of a phrase and splits at wide gaps", () => {
    const cells = rowCells([
      word("Glass", 10, 0),
      word("jar", 44, 0),
      word("12", 200, 0),
    ]);
    assert.deepEqual(
      cells.map((c) => c.text),
      ["Glass jar", "12"],
    );
  });

  test("a cell's confidence is its least sure word", () => {
    const [cell] = rowCells([word("Glass", 10, 0, 90), word("jar", 44, 0, 60)]);
    assert.equal(cell.confidence, 60);
  });
});

describe("layoutRows", () => {
  test("lines cells up under the header's columns, even when right-aligned", () => {
    const rows = layoutRows([
      word("Invoice No: A-1", 10, 0),
      word("Description", 10, 40),
      word("Qty", 200, 40),
      word("Amount", 300, 40),
      word("Glass jar", 10, 60),
      word("12", 206, 60),
      word("30.60", 310, 60),
      word("Lid", 10, 80),
      word("1.00", 310, 80),
    ]);
    assert.deepEqual(
      rows.map((row) => row.map((c) => c.text)),
      [
        ["Invoice No: A-1"],
        ["Description", "Qty", "Amount"],
        ["Glass jar", "12", "30.60"],
        ["Lid", "", "1.00"],
      ],
    );
  });

  test("without a header, returns the rows as found", () => {
    const rows = layoutRows([word("Hello", 0, 0), word("there", 200, 0)]);
    assert.deepEqual(
      rows.map((row) => row.map((c) => c.text)),
      [["Hello", "there"]],
    );
  });
});
