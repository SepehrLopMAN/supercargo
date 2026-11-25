// The default invoice reader. Runs inside the app with open-source libraries and no outside
// service: CSV and XLSX cells, a PDF's text layer, and OCR for scans and photos. Whatever it
// cannot read with confidence is left empty for the merchant to fill in.

import { decodeText, parseCsv } from "./csv.ts";
import { imageSize, MAX_OCR_PIXELS, pngSize } from "./image-size.ts";
import { layoutRows } from "./layout.ts";
import type { TextItem } from "./layout.ts";
import { tesseractOcr } from "./ocr.ts";
import type { OcrEngine } from "./ocr.ts";
import {
  MIN_TEXT_CHARACTERS,
  PdfError,
  readPdfText,
  renderPdfPages,
} from "./pdf.ts";
import { cellsOf, readTable } from "./table.ts";
import type { Cell, TableOptions } from "./table.ts";
import { manualEntryResult } from "./types.ts";
import type {
  InvoiceFile,
  InvoiceReader,
  ReadMethod,
  ReadOptions,
  ReadResult,
  ReadWarning,
} from "./types.ts";
import { readXlsx, XlsxError } from "./xlsx.ts";

export interface LocalReaderDeps {
  /** Tesseract by default; tests pass a fake. */
  ocr?: OcrEngine;
}

const UNREADABLE: ReadWarning = {
  code: "unreadable_file",
  message: "The file could not be opened; enter the invoice by hand.",
};
const EMPTY: ReadWarning = {
  code: "empty_file",
  message: "No text was found in the file; enter the invoice by hand.",
};

function fromTable(
  method: ReadMethod,
  rows: Cell[][],
  tableOptions: TableOptions,
  extra: ReadWarning[] = [],
): ReadResult {
  if (!rows.some((row) => row.some((cell) => cell.text.trim()))) {
    return manualEntryResult([...extra, EMPTY]);
  }
  const table = readTable(rows, tableOptions);
  return {
    method,
    header: table.header,
    lines: table.lines,
    columns: table.columns,
    warnings: [...extra, ...table.warnings],
  };
}

function truncatedWarning(what: string): ReadWarning {
  return {
    code: "truncated",
    message: `The ${what} is longer than the reader reads; the rest was not read.`,
  };
}

/** Stacks the words of several page images top to bottom into one layout. */
async function recognizePages(
  ocr: OcrEngine,
  images: Uint8Array[],
): Promise<TextItem[]> {
  const items: TextItem[] = [];
  let offset = 0;
  for (const image of images) {
    const words = await ocr.recognize(image);
    for (const word of words) items.push({ ...word, y: word.y + offset });
    const height =
      pngSize(image)?.height ??
      Math.max(0, ...words.map((w) => w.y + w.height));
    offset += height + 100;
  }
  return items;
}

export function localInvoiceReader(deps: LocalReaderDeps = {}): InvoiceReader {
  const ocr = deps.ocr ?? tesseractOcr();

  return {
    async read(
      file: InvoiceFile,
      options: ReadOptions = {},
    ): Promise<ReadResult> {
      if (file.bytes.length === 0) return manualEntryResult([EMPTY]);
      switch (file.kind) {
        case "csv": {
          const { rows, truncated } = parseCsv(decodeText(file.bytes));
          return fromTable(
            "csv",
            cellsOf(rows),
            { columns: options.columns },
            truncated ? [truncatedWarning("spreadsheet")] : [],
          );
        }
        case "xlsx": {
          try {
            const { rows, truncated } = readXlsx(file.bytes);
            return fromTable(
              "xlsx",
              cellsOf(rows),
              { columns: options.columns },
              truncated ? [truncatedWarning("spreadsheet")] : [],
            );
          } catch (error) {
            if (error instanceof XlsxError)
              return manualEntryResult([UNREADABLE]);
            throw error;
          }
        }
        case "pdf": {
          try {
            const text = await readPdfText(file.bytes);
            const extra = text.truncated ? [truncatedWarning("document")] : [];
            if (text.characters >= MIN_TEXT_CHARACTERS) {
              return fromTable(
                "pdf_text",
                layoutRows(text.items),
                { joinWrappedDescriptions: true },
                extra,
              );
            }
            const { images, pages } = await renderPdfPages(file.bytes);
            let words: TextItem[];
            try {
              words = await recognizePages(ocr, images);
            } catch {
              return manualEntryResult([UNREADABLE]);
            }
            const scanned: ReadWarning[] = [
              {
                code: "scanned_document",
                message:
                  "The PDF has no text layer and was read with OCR; check every value.",
              },
            ];
            if (pages > images.length)
              scanned.push(truncatedWarning("document"));
            return fromTable(
              "ocr",
              layoutRows(words),
              { joinWrappedDescriptions: true },
              scanned,
            );
          } catch (error) {
            if (error instanceof PdfError)
              return manualEntryResult([UNREADABLE]);
            throw error;
          }
        }
        case "png":
        case "jpeg": {
          const size = imageSize(file.bytes, file.kind);
          if (!size || size.width === 0 || size.height === 0) {
            return manualEntryResult([UNREADABLE]);
          }
          if (size.width * size.height > MAX_OCR_PIXELS) {
            return manualEntryResult([
              {
                code: "unreadable_file",
                message:
                  "The image is too large to read; upload it at a lower resolution or enter the invoice by hand.",
              },
            ]);
          }
          let words: TextItem[];
          try {
            words = await ocr.recognize(file.bytes);
          } catch {
            return manualEntryResult([UNREADABLE]);
          }
          return fromTable("ocr", layoutRows(words), {
            joinWrappedDescriptions: true,
          });
        }
      }
    },
  };
}
