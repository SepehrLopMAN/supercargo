// Checks an uploaded invoice file before anything is stored: its size, and its type read from
// the file's own bytes. The name's extension must agree with the bytes, so a renamed file of
// another kind is refused rather than stored under a misleading type.

export type InvoiceFileType = "pdf" | "csv" | "xlsx" | "png" | "jpeg";

export const MAX_INVOICE_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_NAME_LENGTH = 200;

export const INVOICE_FILE_TYPES: readonly InvoiceFileType[] = [
  "pdf",
  "csv",
  "xlsx",
  "png",
  "jpeg",
];

const EXTENSIONS: Record<InvoiceFileType, readonly string[]> = {
  pdf: [".pdf"],
  csv: [".csv"],
  xlsx: [".xlsx"],
  png: [".png"],
  jpeg: [".jpg", ".jpeg"],
};

export const MIME_TYPES: Record<InvoiceFileType, string> = {
  pdf: "application/pdf",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  png: "image/png",
  jpeg: "image/jpeg",
};

/** For the `accept` attribute of the file input. Only a hint: the server decides. */
export const ACCEPT_ATTRIBUTE = Object.values(EXTENSIONS).flat().join(",");

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const ZIP = [0x50, 0x4b, 0x03, 0x04]; // PK\x03\x04
// Bytes of a text file that suggest it is binary after all: control characters other than tab,
// line feed, form feed and carriage return.
const TEXT_SAMPLE_BYTES = 64 * 1024;

function startsWith(bytes: Uint8Array, magic: readonly number[]): boolean {
  if (bytes.length < magic.length) return false;
  return magic.every((byte, index) => bytes[index] === byte);
}

function contains(bytes: Uint8Array, text: string): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(
    text,
    0,
    "latin1",
  );
}

function looksLikeText(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, TEXT_SAMPLE_BYTES);
  for (const byte of sample) {
    if (byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d)
      continue;
    if (byte < 0x20 || byte === 0x7f) return false;
  }
  return true;
}

/**
 * What the bytes are, whatever the file is called. "text" is any file without a binary
 * signature and without control characters, which is all a CSV file can be checked for.
 * An XLSX file is a ZIP archive with a workbook part; other ZIP files (DOCX, plain archives)
 * are "unknown".
 */
export function sniffFileType(
  bytes: Uint8Array,
): Exclude<InvoiceFileType, "csv"> | "text" | "unknown" {
  if (startsWith(bytes, PDF)) return "pdf";
  if (startsWith(bytes, PNG)) return "png";
  if (startsWith(bytes, JPEG)) return "jpeg";
  if (startsWith(bytes, ZIP)) {
    // Entry names are stored uncompressed in the archive, so the workbook part can be found
    // without unpacking anything.
    return contains(bytes, "[Content_Types].xml") &&
      contains(bytes, "xl/workbook.xml")
      ? "xlsx"
      : "unknown";
  }
  if (bytes.length > 0 && looksLikeText(bytes)) return "text";
  return "unknown";
}

/** The type the name's extension claims, or null for any other extension. */
export function typeFromName(fileName: string): InvoiceFileType | null {
  const lower = fileName.toLowerCase();
  for (const type of INVOICE_FILE_TYPES) {
    if (EXTENSIONS[type].some((extension) => lower.endsWith(extension)))
      return type;
  }
  return null;
}

/**
 * A file name that is safe to store and show: no folders, no control or direction-changing
 * characters, single spaces, at most MAX_FILE_NAME_LENGTH characters with the extension kept.
 */
export function cleanFileName(name: string): string {
  const base = name.split(/[/\\]/).pop() ?? "";
  const cleaned = base
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/ {2,}/g, " ")
    .trim();
  const chars = [...cleaned];
  if (chars.length <= MAX_FILE_NAME_LENGTH) return cleaned;
  const dot = cleaned.lastIndexOf(".");
  const extension = dot > 0 ? [...cleaned.slice(dot)] : [];
  if (extension.length > 10) {
    return chars.slice(0, MAX_FILE_NAME_LENGTH).join("");
  }
  const stem = [...cleaned.slice(0, dot)];
  return (
    stem.slice(0, MAX_FILE_NAME_LENGTH - extension.length).join("") +
    extension.join("")
  );
}

export type InvoiceFileCheck =
  | { ok: true; type: InvoiceFileType; fileName: string; size: number }
  | { ok: false; error: string };

export const FILE_ERRORS = {
  empty: "The file is empty.",
  tooLarge: "The file is larger than 10 MB.",
  unsupported: "Upload a PDF, CSV, XLSX, PNG or JPEG file.",
  mismatch:
    "The file's contents don't match its name. Upload the original PDF, CSV, XLSX, PNG or JPEG file.",
} as const;

/** Checks name, size and contents. The returned `fileName` is the cleaned one to store. */
export function checkInvoiceFile(
  name: string,
  bytes: Uint8Array,
): InvoiceFileCheck {
  if (bytes.length === 0) return { ok: false, error: FILE_ERRORS.empty };
  if (bytes.length > MAX_INVOICE_FILE_BYTES)
    return { ok: false, error: FILE_ERRORS.tooLarge };
  const fileName = cleanFileName(name);
  const claimed = typeFromName(fileName);
  if (claimed === null) return { ok: false, error: FILE_ERRORS.unsupported };
  const sniffed = sniffFileType(bytes);
  const actual = sniffed === "text" ? "csv" : sniffed;
  if (actual !== claimed) return { ok: false, error: FILE_ERRORS.mismatch };
  return { ok: true, type: claimed, fileName, size: bytes.length };
}

export function isInvoiceFileType(value: string): value is InvoiceFileType {
  return (INVOICE_FILE_TYPES as readonly string[]).includes(value);
}
