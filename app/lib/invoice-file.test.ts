// Run: node --test app/lib/invoice-file.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  FILE_ERRORS,
  MAX_FILE_NAME_LENGTH,
  MAX_INVOICE_FILE_BYTES,
  checkInvoiceFile,
  cleanFileName,
  sniffFileType,
  typeFromName,
} from "./invoice-file.ts";

const ascii = (text: string) => new TextEncoder().encode(text);
const bytes = (...values: number[]) => new Uint8Array(values);

// Synthetic samples: only the signatures matter to the checks.
const SAMPLES = {
  pdf: ascii("%PDF-1.7\nsynthetic\n%%EOF"),
  png: bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13),
  jpeg: bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46),
  xlsx: ascii(
    "PK\u0003\u0004....[Content_Types].xml....PK\u0003\u0004....xl/workbook.xml....",
  ),
  docx: ascii(
    "PK\u0003\u0004....[Content_Types].xml....PK\u0003\u0004....word/document.xml....",
  ),
  csv: ascii("Description,Qty,Unit price\r\nGlass Jar 250 ml,12,1.20\r\n"),
};

describe("sniffFileType", () => {
  test("recognises each accepted type by its signature", () => {
    assert.equal(sniffFileType(SAMPLES.pdf), "pdf");
    assert.equal(sniffFileType(SAMPLES.png), "png");
    assert.equal(sniffFileType(SAMPLES.jpeg), "jpeg");
    assert.equal(sniffFileType(SAMPLES.xlsx), "xlsx");
    assert.equal(sniffFileType(SAMPLES.csv), "text");
  });

  test("a ZIP without a workbook is not a spreadsheet", () => {
    assert.equal(sniffFileType(SAMPLES.docx), "unknown");
    assert.equal(
      sniffFileType(ascii("PK\u0003\u0004plain archive")),
      "unknown",
    );
  });

  test("text with control characters or a NUL byte is binary", () => {
    assert.equal(sniffFileType(ascii("a,b\u0000c")), "unknown");
    assert.equal(sniffFileType(bytes(0x4d, 0x5a, 0x90, 0x00)), "unknown"); // an executable
    assert.equal(sniffFileType(ascii("a\tb\nc\r\n\fd")), "text");
  });

  test("text in a legacy 8-bit encoding is still text", () => {
    // "Çay" in Windows-1254: not UTF-8, but a CSV a supplier might send.
    assert.equal(sniffFileType(bytes(0xc7, 0x61, 0x79, 0x2c, 0x31)), "text");
  });

  test("an empty file is unknown", () => {
    assert.equal(sniffFileType(new Uint8Array(0)), "unknown");
  });
});

describe("typeFromName", () => {
  test("maps extensions in any case, both JPEG spellings", () => {
    assert.equal(typeFromName("INV-1.PDF"), "pdf");
    assert.equal(typeFromName("scan.jpg"), "jpeg");
    assert.equal(typeFromName("scan.JPEG"), "jpeg");
    assert.equal(typeFromName("lines.xlsx"), "xlsx");
    assert.equal(typeFromName("lines.csv"), "csv");
    assert.equal(typeFromName("photo.png"), "png");
  });

  test("anything else is null", () => {
    for (const name of ["a.xls", "a.docx", "a.pdf.exe", "pdf", "a.html", ""]) {
      assert.equal(typeFromName(name), null, name);
    }
  });
});

describe("cleanFileName", () => {
  test("keeps only the last path segment", () => {
    assert.equal(cleanFileName("C:\\Users\\x\\inv.pdf"), "inv.pdf");
    assert.equal(cleanFileName("../../etc/inv.pdf"), "inv.pdf");
  });

  test("drops control and direction characters and collapses spaces", () => {
    assert.equal(cleanFileName("inv\u202Efdp.exe"), "invfdp.exe");
    assert.equal(cleanFileName("  my\tinvoice\n  1.pdf "), "my invoice 1.pdf");
  });

  test("shortens a long name but keeps its extension", () => {
    const long = `${"a".repeat(300)}.pdf`;
    const cleaned = cleanFileName(long);
    assert.equal([...cleaned].length, MAX_FILE_NAME_LENGTH);
    assert.ok(cleaned.endsWith(".pdf"));
  });

  test("keeps non-ASCII letters", () => {
    assert.equal(cleanFileName("Çınar fatura.pdf"), "Çınar fatura.pdf");
  });
});

describe("checkInvoiceFile", () => {
  test("accepts each type when name and contents agree", () => {
    const cases: [string, Uint8Array, string][] = [
      ["inv.pdf", SAMPLES.pdf, "pdf"],
      ["inv.png", SAMPLES.png, "png"],
      ["inv.jpg", SAMPLES.jpeg, "jpeg"],
      ["inv.xlsx", SAMPLES.xlsx, "xlsx"],
      ["inv.csv", SAMPLES.csv, "csv"],
    ];
    for (const [name, data, type] of cases) {
      assert.deepEqual(
        checkInvoiceFile(name, data),
        { ok: true, type, fileName: name, size: data.length },
        name,
      );
    }
  });

  test("refuses a file whose contents are another type than its name says", () => {
    assert.deepEqual(checkInvoiceFile("inv.pdf", SAMPLES.png), {
      ok: false,
      error: FILE_ERRORS.mismatch,
    });
    assert.deepEqual(checkInvoiceFile("inv.csv", SAMPLES.pdf), {
      ok: false,
      error: FILE_ERRORS.mismatch,
    });
    assert.deepEqual(checkInvoiceFile("inv.xlsx", SAMPLES.docx), {
      ok: false,
      error: FILE_ERRORS.mismatch,
    });
    assert.deepEqual(checkInvoiceFile("inv.pdf", SAMPLES.csv), {
      ok: false,
      error: FILE_ERRORS.mismatch,
    });
  });

  test("refuses other types even with valid contents", () => {
    assert.deepEqual(checkInvoiceFile("inv.html", ascii("<html></html>")), {
      ok: false,
      error: FILE_ERRORS.unsupported,
    });
    assert.deepEqual(checkInvoiceFile("inv", SAMPLES.pdf), {
      ok: false,
      error: FILE_ERRORS.unsupported,
    });
  });

  test("refuses an empty file and one over 10 MB, and accepts exactly 10 MB", () => {
    assert.deepEqual(checkInvoiceFile("inv.pdf", new Uint8Array(0)), {
      ok: false,
      error: FILE_ERRORS.empty,
    });
    const limit = new Uint8Array(MAX_INVOICE_FILE_BYTES);
    limit.set(SAMPLES.pdf);
    assert.equal(checkInvoiceFile("inv.pdf", limit).ok, true);
    const over = new Uint8Array(MAX_INVOICE_FILE_BYTES + 1);
    over.set(SAMPLES.pdf);
    assert.deepEqual(checkInvoiceFile("inv.pdf", over), {
      ok: false,
      error: FILE_ERRORS.tooLarge,
    });
  });

  test("returns the cleaned name", () => {
    const result = checkInvoiceFile("../x/\u0007inv.pdf", SAMPLES.pdf);
    assert.equal(result.ok && result.fileName, "inv.pdf");
  });
});
