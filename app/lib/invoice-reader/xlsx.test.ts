import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { strToU8, unzipSync, zipSync } from "fflate";
import {
  columnIndex,
  decodeXml,
  excelNumber,
  readXlsx,
  XlsxError,
} from "./xlsx.ts";
import { sampleRows, xlsxOf } from "./test-fixtures.ts";

describe("excelNumber", () => {
  test("shows a stored double the way Excel does, without floating point", () => {
    const cases: [string, string | null][] = [
      ["12", "12"],
      ["30.599999999999998", "30.6"],
      ["0.30000000000000004", "0.3"],
      ["2.5499999999999998", "2.55"],
      ["1E-3", "0.001"],
      ["1.5E3", "1500"],
      ["-7.65", "-7.65"],
      ["0", "0"],
      ["9999999999999.99", "9999999999999.99"],
      ["99999999999999.99", "100000000000000"],
      ["9.9999999999999999", "10"],
      ["abc", null],
    ];
    for (const [raw, expected] of cases)
      assert.equal(excelNumber(raw), expected, raw);
  });
});

describe("columnIndex and decodeXml", () => {
  test("convert references and entities", () => {
    assert.equal(columnIndex("A1"), 0);
    assert.equal(columnIndex("Z9"), 25);
    assert.equal(columnIndex("AB12"), 27);
    assert.equal(
      decodeXml("a &amp; b &lt;c&gt; &#233; &#x20AC;"),
      "a & b <c> é €",
    );
  });
});

/** A workbook whose first sheet holds the given <sheetData> content. */
function workbookWith(sheetData: string, sharedStrings: string): Uint8Array {
  return zipSync({
    "xl/workbook.xml": strToU8(
      '<workbook><sheets><sheet name="A" r:id="rId1"/></sheets></workbook>',
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<worksheet><sheetData>${sheetData}</sheetData></worksheet>`,
    ),
    "xl/sharedStrings.xml": strToU8(`<sst>${sharedStrings}</sst>`),
  });
}

describe("readXlsx", () => {
  test("reads the workbook's first sheet with shared and inline strings", () => {
    for (const inlineStrings of [false, true]) {
      const { rows, truncated } = readXlsx(
        xlsxOf(sampleRows(), { inlineStrings }),
      );
      assert.equal(truncated, false);
      assert.deepEqual(rows[1], ["Invoice No", "INV-1001"]);
      assert.deepEqual(rows[5], [
        "SKU",
        "Description",
        "Qty",
        "Unit Price",
        "Amount",
      ]);
      assert.deepEqual(rows[6], [
        "GJ-250",
        "Glass jar 250ml",
        "12",
        "2.55",
        "30.6",
      ]);
    }
  });

  test("takes the first sheet of the workbook, not the first part in the file", () => {
    const { rows } = readXlsx(
      xlsxOf([["Description", "Qty"]], { extraSheet: true }),
    );
    assert.deepEqual(rows[0], ["Description", "Qty"]);
  });

  test("rounds long stored doubles", () => {
    const { rows } = readXlsx(
      xlsxOf([["Amount"], ["30.6"]], {
        rawNumbers: { A2: "30.599999999999998" },
      }),
    );
    assert.deepEqual(rows[1], ["30.6"]);
  });

  test("joins rich-text runs and leaves out phonetic reading aids", () => {
    const { rows } = readXlsx(
      workbookWith(
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c><c r="D1"/></row>',
        "<si><r><t>Glass </t></r><r><rPr><b/></rPr><t>jar</t></r></si>" +
          '<si><t>茶</t><rPh sb="0" eb="1"><t>ちゃ</t></rPh></si>',
      ),
    );
    assert.deepEqual(rows, [["Glass jar", "", "茶", ""]]);
  });

  test("reads a sheet with unclosed tags in linear time", () => {
    const hostile =
      "<row>" +
      "<c><v>1".repeat(200_000) +
      "<c ".repeat(200_000) +
      "<si>".repeat(200_000);
    const started = Date.now();
    readXlsx(workbookWith(hostile, hostile));
    assert.ok(Date.now() - started < 3000, "took too long");
  });

  test("unpacks only the first sheet, never the other parts", () => {
    const name = "xl/worksheets/sheet2.xml";
    const bytes = zipSync({
      "xl/workbook.xml": strToU8(
        '<workbook><sheets><sheet name="A" r:id="rId1"/><sheet name="B" r:id="rId2"/></sheets></workbook>',
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Widget</t></is></c></row></sheetData></worksheet>',
      ),
      [name]: [strToU8("x".repeat(1000)), { level: 9 }],
    });
    // Break the second sheet's compressed data: unpacking it would throw.
    const header = Buffer.from(bytes).indexOf(`${name}`) - 30;
    assert.ok(header > 0);
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    assert.equal(view.getUint32(header, true), 0x04034b50);
    const start =
      header +
      30 +
      view.getUint16(header + 26, true) +
      view.getUint16(header + 28, true);
    bytes[start] = 0xff;
    assert.throws(() => unzipSync(bytes));
    assert.deepEqual(readXlsx(bytes).rows, [["Widget"]]);
  });

  test("refuses files that are not workbooks", () => {
    assert.throws(() => readXlsx(strToU8("not a zip")), XlsxError);
    assert.throws(
      () => readXlsx(zipSync({ "a.txt": strToU8("x") })),
      XlsxError,
    );
  });
});
