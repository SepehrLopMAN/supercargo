import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { strToU8 } from "fflate";
import { pngSize } from "./image-size.ts";
import { assetFolder, PdfError, readPdfText, renderPdfPages } from "./pdf.ts";
import { textPdf } from "./test-fixtures.ts";

describe("assetFolder", () => {
  test("ends in a forward slash with no backslashes, on every platform", () => {
    const folder = assetFolder("cmaps");
    assert.ok(folder.endsWith("/cmaps/"));
    assert.ok(!folder.includes("\\"));
  });
});

describe("readPdfText", () => {
  test("returns the words with top-down positions", async () => {
    const text = await readPdfText(
      textPdf([
        { text: "Description", x: 50, y: 700 },
        { text: "Glass jar", x: 50, y: 680 },
      ]),
    );
    assert.equal(text.pages, 1);
    assert.equal(text.truncated, false);
    assert.equal(text.characters, "Description".length + "Glassjar".length);
    const [header, line] = text.items;
    assert.equal(header.text, "Description");
    assert.equal(header.x, 50);
    assert.ok(line.y > header.y, "a lower line has a larger y");
    assert.equal(Math.round(line.y - header.y), 20);
  });

  test("throws PdfError for a file that is not a PDF", async () => {
    await assert.rejects(readPdfText(strToU8("not a pdf")), PdfError);
  });
});

describe("renderPdfPages", () => {
  test("renders each page to a PNG at 216 dpi", async () => {
    const { images, pages } = await renderPdfPages(
      textPdf([{ text: "x", x: 1, y: 1 }]),
    );
    assert.equal(pages, 1);
    assert.deepEqual(pngSize(images[0]), { width: 595 * 3, height: 842 * 3 });
  });
});
