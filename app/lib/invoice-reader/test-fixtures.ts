// Synthetic invoice files for the reader's tests, built in code: no real documents.

import { deflateSync } from "node:zlib";
import { strToU8, zipSync } from "fflate";

/** One synthetic invoice, used for every file type so the results can be compared. */
export const SAMPLE = {
  number: "INV-1001",
  date: "2026-11-03",
  lines: [
    {
      sku: "GJ-250",
      description: "Glass jar 250ml",
      quantity: "12",
      unitPrice: "2.55",
      total: "30.60",
    },
    {
      sku: "LID-63",
      description: "Metal lid 63mm",
      quantity: "24",
      unitPrice: "0.40",
      total: "9.60",
    },
    {
      sku: "LBL-01",
      description: "Paper label roll",
      quantity: "2",
      unitPrice: "7.50",
      total: "15.00",
    },
  ],
  subtotal: "55.20",
  tax: "11.04",
  shipping: "5.00",
  total: "71.24",
};

/** The sample as CSV rows, header block, table and totals. */
export function sampleRows(): string[][] {
  return [
    ["Synthetic Supplier A", "", "", "", ""],
    ["Invoice No", SAMPLE.number, "", "", ""],
    ["Invoice Date", SAMPLE.date, "", "", ""],
    ["Currency", "EUR", "", "", ""],
    [],
    ["SKU", "Description", "Qty", "Unit Price", "Amount"],
    ...SAMPLE.lines.map((l) => [
      l.sku,
      l.description,
      l.quantity,
      l.unitPrice,
      l.total,
    ]),
    [],
    ["", "", "", "Subtotal", SAMPLE.subtotal],
    ["", "", "", "VAT 20%", SAMPLE.tax],
    ["", "", "", "Shipping", SAMPLE.shipping],
    ["", "", "", "Total", SAMPLE.total],
  ];
}

export function csvOf(rows: string[][], delimiter = ","): string {
  return rows
    .map((row) =>
      row
        .map((cell) =>
          /[",\n;]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell,
        )
        .join(delimiter),
    )
    .join("\r\n");
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function columnName(index: number): string {
  let name = "";
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

export interface XlsxOptions {
  /** Raw <v> text to store for numeric cells, by "A1" reference, e.g. Excel's long doubles. */
  rawNumbers?: Record<string, string>;
  /** Write strings inline instead of in the shared strings part. */
  inlineStrings?: boolean;
  /** A sheet before the invoice sheet in the file's part order, not first in the workbook. */
  extraSheet?: boolean;
}

/** A minimal XLSX workbook with the rows on its first sheet. Numbers stay numeric cells. */
export function xlsxOf(
  rows: string[][],
  options: XlsxOptions = {},
): Uint8Array {
  const shared: string[] = [];
  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((text, c) => {
          if (text === "") return "";
          const ref = `${columnName(c)}${r + 1}`;
          const raw = options.rawNumbers?.[ref];
          if (raw !== undefined) return `<c r="${ref}"><v>${raw}</v></c>`;
          if (/^-?\d+(\.\d+)?$/.test(text))
            return `<c r="${ref}"><v>${text}</v></c>`;
          if (options.inlineStrings) {
            return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(text)}</t></is></c>`;
          }
          shared.push(text);
          return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  const ns =
    'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  const rel =
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const files: Record<string, Uint8Array> = {
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types/>'),
    "xl/workbook.xml": strToU8(
      `<?xml version="1.0"?><workbook ${ns} ${rel}><sheets><sheet name="Invoice" sheetId="1" r:id="rId7"/>${options.extraSheet ? '<sheet name="Other" sheetId="2" r:id="rId1"/>' : ""}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": strToU8(
      `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId7" Type="worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
    ),
    "xl/worksheets/sheet2.xml": strToU8(
      `<?xml version="1.0"?><worksheet ${ns}><sheetData>${sheetRows}</sheetData></worksheet>`,
    ),
    "xl/worksheets/sheet1.xml": strToU8(
      `<?xml version="1.0"?><worksheet ${ns}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Not the invoice</t></is></c></row></sheetData></worksheet>`,
    ),
  };
  if (shared.length > 0) {
    files["xl/sharedStrings.xml"] = strToU8(
      `<?xml version="1.0"?><sst ${ns}>${shared.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join("")}</sst>`,
    );
  }
  return zipSync(files);
}

export interface PdfText {
  text: string;
  x: number;
  /** Baseline, from the bottom of the page (PDF coordinates). */
  y: number;
}

function pdfString(text: string): string {
  return `(${text.replace(/[\\()]/g, (c) => `\\${c}`)})`;
}

function buildPdf(objects: (string | Uint8Array)[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (part: string | Uint8Array) => {
    const bytes = typeof part === "string" ? strToU8(part, true) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  push("%PDF-1.4\n");
  const offsets: number[] = [];
  objects.forEach((object, i) => {
    offsets.push(length);
    push(`${i + 1} 0 obj\n`);
    push(object);
    push("\nendobj\n");
  });
  const xref = length;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets)
    push(`${String(offset).padStart(10, "0")} 00000 n \n`);
  push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** A one-page PDF (A4) with a text layer: each item drawn in Helvetica 10 pt. */
export function textPdf(items: PdfText[]): Uint8Array {
  const content = items
    .map(
      (item) =>
        `BT /F1 10 Tf ${item.x} ${item.y} Td ${pdfString(item.text)} Tj ET`,
    )
    .join("\n");
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ]);
}

/** The sample invoice laid out as a page: positions in PDF points, baseline from the bottom. */
export function samplePdfItems(): PdfText[] {
  const columns = {
    sku: 40,
    description: 110,
    quantity: 330,
    unitPrice: 400,
    total: 490,
  };
  const items: PdfText[] = [
    { text: "Synthetic Supplier A", x: 40, y: 800 },
    { text: `Invoice No: ${SAMPLE.number}`, x: 40, y: 780 },
    { text: "Date: 03.11.2026", x: 40, y: 765 },
    { text: "All amounts in EUR", x: 40, y: 750 },
    { text: "SKU", x: columns.sku, y: 700 },
    { text: "Description", x: columns.description, y: 700 },
    { text: "Qty", x: columns.quantity, y: 700 },
    { text: "Unit Price", x: columns.unitPrice, y: 700 },
    { text: "Amount", x: columns.total, y: 700 },
  ];
  SAMPLE.lines.forEach((line, i) => {
    const y = 680 - i * 30;
    items.push(
      { text: line.sku, x: columns.sku, y },
      { text: line.description, x: columns.description, y },
      { text: line.quantity, x: columns.quantity, y },
      { text: line.unitPrice, x: columns.unitPrice, y },
      { text: line.total, x: columns.total, y },
    );
  });
  // A wrapped second line of the first description.
  items.push({ text: "(clear, food safe)", x: columns.description, y: 668 });
  items.push(
    { text: "Subtotal", x: columns.unitPrice, y: 560 },
    { text: SAMPLE.subtotal, x: columns.total, y: 560 },
    { text: "VAT 20%", x: columns.unitPrice, y: 545 },
    { text: SAMPLE.tax, x: columns.total, y: 545 },
    { text: "Shipping", x: columns.unitPrice, y: 530 },
    { text: SAMPLE.shipping, x: columns.total, y: 530 },
    { text: "Total", x: columns.unitPrice, y: 515 },
    { text: SAMPLE.total, x: columns.total, y: 515 },
  );
  return items;
}

/** A one-page PDF with no text layer: the page is one greyscale image (a "scan"). */
export function imagePdf(
  gray: Uint8Array,
  width: number,
  height: number,
): Uint8Array {
  const data = deflateSync(gray);
  const content = `q 595 0 0 842 0 0 cm /Im1 Do Q`;
  return buildPdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
    concat(
      strToU8(
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`,
      ),
      data,
      strToU8("\nendstream"),
    ),
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ]);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * The sample invoice drawn as an image (white page, black sans-serif text), as a canvas, for
 * OCR tests. Uses whatever sans-serif font the system has.
 */
export async function sampleCanvas(scale = 2) {
  const { createCanvas } = await import("@napi-rs/canvas");
  const width = 595 * scale;
  const height = 842 * scale;
  const canvas = createCanvas(width, height);
  const g = canvas.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, width, height);
  g.fillStyle = "#000000";
  g.font = `${12 * scale}px sans-serif`;
  for (const item of samplePdfItems()) {
    if (item.text.startsWith("(")) continue; // wrapped line: OCR test keeps to one line each
    g.fillText(item.text, item.x * scale, (842 - item.y) * scale);
  }
  return { canvas, width, height };
}

export async function samplePng(): Promise<Uint8Array> {
  const { canvas } = await sampleCanvas();
  return canvas.toBuffer("image/png");
}

export async function sampleJpeg(): Promise<Uint8Array> {
  const { canvas } = await sampleCanvas();
  return canvas.toBuffer("image/jpeg", 92);
}

/** The sample image as 8-bit greyscale pixels, for a scanned PDF. */
export async function sampleGray(): Promise<{
  gray: Uint8Array;
  width: number;
  height: number;
}> {
  const { canvas, width, height } = await sampleCanvas();
  const rgba = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) gray[i] = rgba[i * 4];
  return { gray, width, height };
}
