// What an invoice reader returns, whichever way the document was read.
//
// A reader only turns a file into fields. It never decides whether the invoice is right:
// that is `match()` in invoice-match.ts, on the values the merchant has seen and corrected.
// Every value is a string as read (amounts as plain decimal strings), or null when the reader
// could not read it with confidence. Null is the normal way to say "the merchant fills this in";
// a reader never guesses a number.

export type InvoiceFileKind = "csv" | "xlsx" | "pdf" | "png" | "jpeg";

export interface InvoiceFile {
  bytes: Uint8Array;
  /** The type already checked from the bytes at upload. */
  kind: InvoiceFileKind;
}

export const LINE_FIELDS = [
  "description",
  "supplierSku",
  "quantity",
  "unitPrice",
  "lineTotal",
] as const;
export type LineField = (typeof LINE_FIELDS)[number];

export const HEADER_FIELDS = [
  "invoiceNumber",
  "invoiceDate",
  "currency",
  "subtotal",
  "tax",
  "shipping",
  "total",
] as const;
export type HeaderField = (typeof HEADER_FIELDS)[number];

/**
 * How sure the reader is of a value, 0 to 100. 100 for a value taken from a spreadsheet cell
 * under a recognised column, lower for text found by layout or OCR. 0 when the value is null.
 */
export type Confidence = number;

export interface ReadLine {
  values: Record<LineField, string | null>;
  confidence: Record<LineField, Confidence>;
}

export interface ReadHeader {
  values: Record<HeaderField, string | null>;
  confidence: Record<HeaderField, Confidence>;
}

/** Which column of the table was taken for which field (0-based), and the header text there. */
export type ColumnMapping = Partial<Record<LineField, number>>;

export interface DetectedColumns {
  mapping: ColumnMapping;
  /** The header row's texts, so the merchant can pick another column for a field. */
  headers: string[];
}

export type ReadMethod =
  /** Cells of a CSV file. */
  | "csv"
  /** Cells of the first sheet of an XLSX workbook. */
  | "xlsx"
  /** The text layer of a PDF, grouped into rows and columns by position. */
  | "pdf_text"
  /** Optical character recognition of an image or a scanned PDF. */
  | "ocr"
  /** Nothing could be read; the merchant enters the invoice by hand. */
  | "none";

export type ReadWarningCode =
  /** The file could not be opened as its type (damaged, encrypted, not what it claims). */
  | "unreadable_file"
  /** The file has no text or cells at all. */
  | "empty_file"
  /** No row looks like a line-item table header. */
  | "no_table_found"
  /** A PDF without a text layer was read with OCR. */
  | "scanned_document"
  /** Some values were read with low confidence and should be checked. */
  | "low_confidence"
  /** Rows under the table header that have text but no quantity or amount were left out. */
  | "rows_skipped"
  /** The document is longer than the reader reads; later pages or rows were not read. */
  | "truncated"
  /** A date was found but day and month could be either way round. */
  | "ambiguous_date";

export interface ReadWarning {
  code: ReadWarningCode;
  message: string;
}

export interface ReadResult {
  method: ReadMethod;
  header: ReadHeader;
  lines: ReadLine[];
  /** The table header found, or null when there was none (PDF, OCR and none: null too). */
  columns: DetectedColumns | null;
  warnings: ReadWarning[];
}

export interface ReadOptions {
  /**
   * The merchant's own choice of columns for a CSV or XLSX file, replacing the detected one
   * for the fields it names. Column numbers are 0-based.
   */
  columns?: ColumnMapping;
}

export interface InvoiceReader {
  read(file: InvoiceFile, options?: ReadOptions): Promise<ReadResult>;
}

/** A header with nothing read. */
export function emptyHeader(): ReadHeader {
  const values = {} as Record<HeaderField, string | null>;
  const confidence = {} as Record<HeaderField, Confidence>;
  for (const field of HEADER_FIELDS) {
    values[field] = null;
    confidence[field] = 0;
  }
  return { values, confidence };
}

/** A line with nothing read. */
export function emptyLine(): ReadLine {
  const values = {} as Record<LineField, string | null>;
  const confidence = {} as Record<LineField, Confidence>;
  for (const field of LINE_FIELDS) {
    values[field] = null;
    confidence[field] = 0;
  }
  return { values, confidence };
}

/** The result for a file nothing could be read from: the merchant enters it by hand. */
export function manualEntryResult(warnings: ReadWarning[]): ReadResult {
  return {
    method: "none",
    header: emptyHeader(),
    lines: [],
    columns: null,
    warnings,
  };
}
