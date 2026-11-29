// Run: node --test app/lib/csv.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { csvCell, csvFileName, csvResponse, toCsv } from "./csv.ts";

describe("csvCell", () => {
  test("plain text and numbers are written as they are; null is empty", () => {
    assert.equal(csvCell("Packing Tape"), "Packing Tape");
    assert.equal(csvCell(12), "12");
    assert.equal(csvCell("2.50"), "2.50");
    assert.equal(csvCell(null), "");
    assert.equal(csvCell(""), "");
  });

  test("commas, quotes and line breaks are quoted, quotes doubled", () => {
    assert.equal(csvCell("Smith, Jones & Co"), '"Smith, Jones & Co"');
    assert.equal(csvCell('The "Best" Mugs'), '"The ""Best"" Mugs"');
    assert.equal(csvCell("line one\nline two"), '"line one\nline two"');
    assert.equal(csvCell("a\r\nb"), '"a\r\nb"');
  });

  test("text that a spreadsheet would run as a formula gets a leading apostrophe", () => {
    assert.equal(csvCell("=1+1"), "'=1+1");
    assert.equal(csvCell("+44 20 7946 0000"), "'+44 20 7946 0000");
    assert.equal(csvCell("-sale"), "'-sale");
    assert.equal(csvCell("@SUM(A1)"), "'@SUM(A1)");
    assert.equal(csvCell("\tlead"), "'\tlead");
    assert.equal(csvCell("\rlead"), '"\'\rlead"');
    assert.equal(
      csvCell('=HYPERLINK("http://x","y")'),
      `"'=HYPERLINK(""http://x"",""y"")"`,
    );
  });

  test("negative amounts stay numbers", () => {
    assert.equal(csvCell("-2.50"), "-2.50");
    assert.equal(csvCell("-2"), "-2");
    assert.equal(csvCell(-3), "-3");
    assert.equal(csvCell("-2.5.1"), "'-2.5.1");
  });

  test("accented and non-Latin names pass through", () => {
    assert.equal(csvCell("Çınar Tekstil"), "Çınar Tekstil");
  });

  test("a number that is not finite is refused", () => {
    assert.throws(() => csvCell(Number.NaN));
    assert.throws(() => csvCell(Infinity));
  });
});

describe("toCsv", () => {
  test("byte order mark, header, CRLF rows and a final line end", () => {
    assert.equal(
      toCsv(
        ["Item", "Qty"],
        [
          ["Mug, blue", 10],
          ["Jar", null],
        ],
      ),
      '\uFEFFItem,Qty\r\n"Mug, blue",10\r\nJar,\r\n',
    );
  });

  test("an empty list is the header only", () => {
    assert.equal(toCsv(["Item", "Qty"], []), "\uFEFFItem,Qty\r\n");
  });

  test("a row with the wrong number of cells is a programming error", () => {
    assert.throws(() => toCsv(["Item", "Qty"], [["Mug"]]), /row 1 has 1 cells/);
  });
});

describe("csvFileName and csvResponse", () => {
  test("names the list and the UTC day", () => {
    assert.equal(
      csvFileName("purchase-orders", new Date("2026-11-28T23:30:00Z")),
      "purchase-orders-2026-11-28.csv",
    );
  });

  test("sends the file as a UTF-8 CSV attachment that is not cached", async () => {
    const response = csvResponse("\uFEFFa\r\n", "suppliers-2026-11-28.csv");
    assert.equal(
      response.headers.get("Content-Type"),
      "text/csv; charset=utf-8",
    );
    assert.equal(
      response.headers.get("Content-Disposition"),
      'attachment; filename="suppliers-2026-11-28.csv"',
    );
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    // text() would drop the byte order mark, so compare the bytes.
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.deepEqual([...bytes], [0xef, 0xbb, 0xbf, 0x61, 0x0d, 0x0a]);
  });

  test("refuses a file name that would need escaping", () => {
    assert.throws(() => csvResponse("", 'a".csv'));
  });
});
