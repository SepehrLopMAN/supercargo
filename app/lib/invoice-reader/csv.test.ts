import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { decodeText, detectDelimiter, MAX_CSV_ROWS, parseCsv } from "./csv.ts";

describe("decodeText", () => {
  test("reads UTF-8 and drops the byte order mark", () => {
    const bytes = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode("Çay,1"),
    ]);
    assert.equal(decodeText(bytes), "Çay,1");
  });

  test("falls back to Windows-1252 for bytes that are not UTF-8", () => {
    assert.equal(decodeText(new Uint8Array([0x80, 0x35])), "€5");
  });
});

describe("detectDelimiter", () => {
  test("finds comma, semicolon and tab", () => {
    assert.equal(detectDelimiter("a,b,c\n1,2,3"), ",");
    assert.equal(detectDelimiter("a;b;c\n1,5;2,5;3"), ";");
    assert.equal(detectDelimiter("a\tb\tc\n1\t2\t3"), "\t");
  });

  test("ignores commas inside quotes", () => {
    assert.equal(detectDelimiter('a;"x, y, z";c\n1;"2,3";4'), ";");
  });
});

describe("parseCsv", () => {
  test("handles quotes, doubled quotes, line breaks in quotes and CRLF", () => {
    const { rows } = parseCsv(
      'Desc,Qty\r\n"Jar, ""large""",2\r\n"two\nlines",3\r\n',
    );
    assert.deepEqual(rows, [
      ["Desc", "Qty"],
      ['Jar, "large"', "2"],
      ["two\nlines", "3"],
    ]);
  });

  test("keeps a last row without a line break and empty fields", () => {
    assert.deepEqual(parseCsv("a,,c\n1,2").rows, [
      ["a", "", "c"],
      ["1", "2"],
    ]);
  });

  test("stops at the row limit and says so", () => {
    const text = "a,b\n".repeat(MAX_CSV_ROWS + 5);
    const parsed = parseCsv(text);
    assert.equal(parsed.rows.length, MAX_CSV_ROWS);
    assert.equal(parsed.truncated, true);
  });
});
