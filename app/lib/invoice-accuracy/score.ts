// Scores one reader result against the known answer, field by field and line by line.

import { compare, parseDecimal } from "../decimal.ts";
import { HEADER_FIELDS, LINE_FIELDS } from "../invoice-reader/types.ts";
import type {
  HeaderField,
  LineField,
  ReadResult,
} from "../invoice-reader/types.ts";
import type { ExpectedHeader, ExpectedLine } from "./invoices.ts";

/**
 * - correct: read, and equal to the answer.
 * - wrong: read, but not the answer (or read where the invoice has no such value).
 * - missing: the invoice has the value; the reader left it empty.
 * - absent: neither the invoice nor the reader has a value. Not counted.
 */
export type Outcome = "correct" | "wrong" | "missing" | "absent";

export interface Counts {
  /** Values the invoice has. */
  expected: number;
  /** Values the reader returned (correct + wrong). */
  found: number;
  correct: number;
  wrong: number;
  missing: number;
}

export interface Score {
  header: Record<HeaderField, Outcome>;
  lineFields: Record<LineField, Counts>;
  expectedLines: number;
  readLines: number;
  /** Expected lines with every field correct. */
  correctLines: number;
  /** All counted values, header and lines. */
  fields: Counts;
}

const AMOUNT_FIELDS = new Set<string>([
  "quantity",
  "unitPrice",
  "lineTotal",
  "subtotal",
  "tax",
  "shipping",
  "total",
]);

function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function sameValue(field: string, expected: string, read: string) {
  if (AMOUNT_FIELDS.has(field)) {
    const a = parseDecimal(expected);
    const b = parseDecimal(read);
    return a !== null && b !== null && compare(a, b) === 0;
  }
  return normalizeText(expected) === normalizeText(read);
}

export function outcome(
  field: string,
  expected: string | null,
  read: string | null,
): Outcome {
  if (read === null || normalizeText(read) === "") {
    return expected === null ? "absent" : "missing";
  }
  if (expected === null) return "wrong";
  return sameValue(field, expected, read) ? "correct" : "wrong";
}

export function emptyCounts(): Counts {
  return { expected: 0, found: 0, correct: 0, wrong: 0, missing: 0 };
}

/** Adds one value's outcome; `expected` is the answer, null when the invoice has none. */
export function addOutcome(
  counts: Counts,
  result: Outcome,
  expected: string | null,
): void {
  if (result === "absent") return;
  if (expected !== null) counts.expected++;
  if (result === "missing") {
    counts.missing++;
    return;
  }
  counts.found++;
  if (result === "correct") counts.correct++;
  else counts.wrong++;
}

export function addCounts(into: Counts, from: Counts): void {
  into.expected += from.expected;
  into.found += from.found;
  into.correct += from.correct;
  into.wrong += from.wrong;
  into.missing += from.missing;
}

/**
 * Lines are paired in order: the reader keeps the document's order, and a line it skipped or
 * merged shows as wrong values on the lines after it, which is what the merchant would see.
 */
export function scoreResult(
  result: ReadResult,
  expected: { header: ExpectedHeader; lines: ExpectedLine[] },
): Score {
  const fields = emptyCounts();
  const header = {} as Record<HeaderField, Outcome>;
  for (const field of HEADER_FIELDS) {
    header[field] = outcome(
      field,
      expected.header[field],
      result.header.values[field],
    );
    addOutcome(fields, header[field], expected.header[field]);
  }
  const lineFields = {} as Record<LineField, Counts>;
  for (const field of LINE_FIELDS) lineFields[field] = emptyCounts();

  let correctLines = 0;
  const count = Math.max(expected.lines.length, result.lines.length);
  for (let i = 0; i < count; i++) {
    const want = expected.lines[i];
    const got = result.lines[i]?.values;
    let allCorrect = want !== undefined;
    for (const field of LINE_FIELDS) {
      const answer = want?.[field] ?? null;
      const o = outcome(field, answer, got?.[field] ?? null);
      // An extra line the invoice doesn't have: its values count as wrong.
      addOutcome(lineFields[field], o, answer);
      addOutcome(fields, o, answer);
      if (o === "wrong" || o === "missing") allCorrect = false;
    }
    if (allCorrect) correctLines++;
  }
  return {
    header,
    lineFields,
    expectedLines: expected.lines.length,
    readLines: result.lines.length,
    correctLines,
    fields,
  };
}
