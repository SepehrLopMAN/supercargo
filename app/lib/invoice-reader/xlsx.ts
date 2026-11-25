// XLSX workbooks: the cells of the first worksheet as text.
//
// An XLSX file is a ZIP of XML parts. Only three are read: the workbook (to find the first
// sheet), its relationships (to find the sheet's part) and the shared strings. The XML is
// written by spreadsheet programs in a fixed shape, so a small scanner reads it; no formulas
// are evaluated, the cached value Excel saved is used.

import { unzipSync } from "fflate";

export const MAX_XLSX_ROWS = 10_000;
export const MAX_XLSX_COLUMNS = 100;
/** Largest uncompressed part read: guards against a ZIP that expands to gigabytes. */
export const MAX_PART_BYTES = 30 * 1024 * 1024;

export class XlsxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxError";
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXml(text: string): string {
  return text.replace(
    /&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
    (whole, name: string) => {
      if (name.startsWith("#x") || name.startsWith("#X")) {
        const code = parseInt(name.slice(2), 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      if (name.startsWith("#")) {
        const code = parseInt(name.slice(1), 10);
        return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[name] ?? whole;
    },
  );
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`,
  ).exec(tag);
  return match ? decodeXml(match[1] ?? match[2] ?? "") : null;
}

/** "AB12" → 27 (0-based column of AB). */
export function columnIndex(reference: string): number | null {
  const letters = /^([A-Z]{1,3})\d*$/.exec(reference.toUpperCase());
  if (!letters) return null;
  let index = 0;
  for (const char of letters[1]) index = index * 26 + (char.charCodeAt(0) - 64);
  return index - 1;
}

/**
 * The number Excel stored, as Excel shows it: rounded to 15 significant digits, without an
 * exponent and without trailing zeros. "30.599999999999998" → "30.6", "1E-3" → "0.001".
 * Works on the digits as text, so no binary floating point is involved.
 */
export function excelNumber(raw: string): string | null {
  const match = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(
    raw.trim(),
  );
  if (!match || (!match[2] && !match[3])) return null;
  const negative = match[1] === "-";
  let digits = `${match[2]}${match[3] ?? ""}`;
  let point = match[2].length + Number(match[4] ?? 0);
  const leading = digits.length - digits.replace(/^0+/, "").length;
  digits = digits.slice(leading);
  point -= leading;
  if (!digits) return "0";
  if (digits.length > 15) {
    const roundUp = digits.charCodeAt(15) >= 53; // "5"
    let kept = digits.slice(0, 15).split("").map(Number);
    if (roundUp) {
      let i = kept.length - 1;
      while (i >= 0 && kept[i] === 9) kept[i--] = 0;
      if (i < 0) {
        kept = [1, ...kept];
        point++;
      } else kept[i]++;
    }
    digits = kept.join("");
  }
  digits = digits.replace(/0+$/, "");
  if (!digits) return "0";
  if (point > 30 || point < -30) return null;
  let text: string;
  if (point <= 0) text = `0.${"0".repeat(-point)}${digits}`;
  else if (point >= digits.length)
    text = digits + "0".repeat(point - digits.length);
  else text = `${digits.slice(0, point)}.${digits.slice(point)}`;
  return negative ? `-${text}` : text;
}

interface Tag {
  /** Local name without a namespace prefix: "c", "v", "t". */
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attributes: string;
  /** Text between this tag and the next one, entities still encoded. */
  textAfter: string;
}

/**
 * The tags of an XML document in order, each with the text that follows it. One pass, and a
 * tag can't run past the next "<", so a document with unclosed tags is still read in linear
 * time.
 */
function* tags(xml: string): Generator<Tag> {
  const pattern = /<(\/?)(?:[\w.-]+:)?([\w.-]+)([^<>]*)>/g;
  let match: RegExpExecArray | null;
  let previous: Omit<Tag, "textAfter"> | null = null;
  let textStart = 0;
  while ((match = pattern.exec(xml)) !== null) {
    if (previous)
      yield { ...previous, textAfter: xml.slice(textStart, match.index) };
    const attributes = match[3];
    previous = {
      name: match[2],
      closing: match[1] === "/",
      selfClosing: attributes.endsWith("/"),
      attributes,
    };
    textStart = pattern.lastIndex;
  }
  if (previous) yield { ...previous, textAfter: xml.slice(textStart) };
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  let current: string | null = null;
  let phonetic = 0;
  for (const tag of tags(xml)) {
    if (tag.name === "si") {
      if (tag.closing) {
        if (current !== null) strings.push(current);
        current = null;
      } else if (tag.selfClosing) strings.push("");
      else current = "";
    } else if (tag.name === "rPh") {
      // Phonetic runs hold reading aids, not the cell's text.
      if (!tag.selfClosing) phonetic += tag.closing ? -1 : 1;
    } else if (tag.name === "t" && !tag.closing && !tag.selfClosing) {
      if (current !== null && phonetic === 0)
        current += decodeXml(tag.textAfter);
    }
  }
  return strings;
}

function firstSheetPath(workbook: string, rels: string): string {
  const sheet = /<(?:\w+:)?sheet\s([^>]*)\/?>/.exec(workbook);
  if (!sheet) throw new XlsxError("The workbook has no sheet");
  const id = attribute(sheet[1], "r:id") ?? attribute(sheet[1], "[\\w]+:id");
  if (!id) throw new XlsxError("The workbook's first sheet has no part");
  for (const match of rels.matchAll(/<(?:\w+:)?Relationship\s([^>]*)\/?>/g)) {
    if (attribute(match[1], "Id") !== id) continue;
    const target = attribute(match[1], "Target") ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    // Resolve "xl/../x" style targets and refuse anything outside the archive.
    const parts: string[] = [];
    for (const part of path.split("/")) {
      if (part === "..") parts.pop();
      else if (part && part !== ".") parts.push(part);
    }
    return parts.join("/");
  }
  throw new XlsxError("The first sheet's part is missing");
}

export interface ParsedSheet {
  rows: string[][];
  truncated: boolean;
}

function cellText(
  type: string,
  value: string | null,
  inline: string,
  strings: string[],
) {
  const raw = value === null ? "" : decodeXml(value);
  if (type === "s") return strings[Number(raw)] ?? "";
  if (type === "inlineStr") return inline;
  if (type === "str" || type === "e") return raw;
  if (type === "b") return raw === "1" ? "TRUE" : "FALSE";
  return raw ? (excelNumber(raw) ?? raw) : "";
}

function parseSheet(xml: string, strings: string[]): ParsedSheet {
  const rows: string[][] = [];
  let truncated = false;
  let nextRow = 0;
  let row: string[] | null = null;
  let nextColumn = 0;
  let cell: {
    column: number;
    type: string;
    value: string | null;
    inline: string;
  } | null = null;

  const endCell = () => {
    if (!row || !cell) return;
    if (cell.column >= MAX_XLSX_COLUMNS) truncated = true;
    else {
      while (row.length < cell.column) row.push("");
      row[cell.column] = cellText(cell.type, cell.value, cell.inline, strings);
    }
    cell = null;
  };

  for (const tag of tags(xml)) {
    if (tag.name === "row") {
      if (tag.closing) {
        endCell();
        row = null;
        continue;
      }
      const number =
        Number(attribute(tag.attributes, "r") ?? "") || nextRow + 1;
      nextRow = number;
      if (number > MAX_XLSX_ROWS) {
        truncated = true;
        break;
      }
      while (rows.length < number - 1) rows.push([]);
      row = [];
      rows[number - 1] = row;
      nextColumn = 0;
      if (tag.selfClosing) row = null;
    } else if (tag.name === "c" && row) {
      if (tag.closing) {
        endCell();
        continue;
      }
      endCell();
      const reference = attribute(tag.attributes, "r");
      const column = (reference ? columnIndex(reference) : null) ?? nextColumn;
      nextColumn = column + 1;
      cell = {
        column,
        type: attribute(tag.attributes, "t") ?? "n",
        value: null,
        inline: "",
      };
      if (tag.selfClosing) endCell();
    } else if (cell && !tag.closing && !tag.selfClosing) {
      if (tag.name === "v") cell.value = tag.textAfter;
      else if (tag.name === "t") cell.inline += decodeXml(tag.textAfter);
    }
  }
  return { rows, truncated };
}

function unzipParts(
  bytes: Uint8Array,
  wanted: (name: string) => boolean,
): Record<string, Uint8Array> {
  try {
    return unzipSync(bytes, {
      filter: (file) =>
        file.originalSize <= MAX_PART_BYTES && wanted(file.name),
    });
  } catch {
    throw new XlsxError("The file is not a readable XLSX workbook");
  }
}

/**
 * The first worksheet of an XLSX file as rows of cell texts. Throws XlsxError if unreadable.
 *
 * The workbook is unpacked in two passes: first its index, then only the first sheet and the
 * shared strings. Unpacking every sheet at once would let a file with hundreds of sheets expand
 * to gigabytes, even with each part capped.
 */
export function readXlsx(bytes: Uint8Array): ParsedSheet {
  const decode = (part: Uint8Array | undefined) =>
    part ? new TextDecoder("utf-8").decode(part) : null;
  const index = unzipParts(
    bytes,
    (name) =>
      name === "xl/workbook.xml" || name === "xl/_rels/workbook.xml.rels",
  );
  const workbook = decode(index["xl/workbook.xml"]);
  const rels = decode(index["xl/_rels/workbook.xml.rels"]);
  if (!workbook || !rels)
    throw new XlsxError("The workbook's parts are missing or too large");
  const sheetPath = firstSheetPath(workbook, rels);
  const files = unzipParts(
    bytes,
    (name) => name === sheetPath || name === "xl/sharedStrings.xml",
  );
  const text = (name: string) => decode(files[name]);
  const sheet = text(sheetPath);
  if (sheet === null)
    throw new XlsxError("The first sheet is missing or too large");
  const shared = text("xl/sharedStrings.xml");
  return parseSheet(sheet, shared ? parseSharedStrings(shared) : []);
}
