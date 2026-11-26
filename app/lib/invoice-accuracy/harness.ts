// Runs a reader on every fixture, totals the scores and compares them with a saved baseline.

import { HEADER_FIELDS, LINE_FIELDS } from "../invoice-reader/types.ts";
import type {
  HeaderField,
  InvoiceReader,
  LineField,
  ReadMethod,
} from "../invoice-reader/types.ts";
import type { Fixture } from "./fixtures.ts";
import { addCounts, addOutcome, emptyCounts, scoreResult } from "./score.ts";
import type { Counts, Score } from "./score.ts";

export interface ReaderUnderTest {
  name: string;
  reader: InvoiceReader;
  /** Cost of reading one invoice in US dollars, as a decimal string ("0" for local readers). */
  costPerInvoice: string;
}

export interface FixtureReport {
  id: string;
  layout: string;
  method: ReadMethod;
  milliseconds: number;
  score: Score;
}

export interface AccuracyReport {
  reader: string;
  costPerInvoice: string;
  fixtures: FixtureReport[];
  header: Record<HeaderField, Counts>;
  lineFields: Record<LineField, Counts>;
  fields: Counts;
  expectedLines: number;
  correctLines: number;
  totalMilliseconds: number;
}

export async function runAccuracy(
  subject: ReaderUnderTest,
  fixtures: Fixture[],
  now: () => number = () => performance.now(),
): Promise<AccuracyReport> {
  const header = {} as Record<HeaderField, Counts>;
  for (const field of HEADER_FIELDS) header[field] = emptyCounts();
  const lineFields = {} as Record<LineField, Counts>;
  for (const field of LINE_FIELDS) lineFields[field] = emptyCounts();
  const fields = emptyCounts();
  const reports: FixtureReport[] = [];
  let expectedLines = 0;
  let correctLines = 0;
  let totalMilliseconds = 0;

  for (const fixture of fixtures) {
    const bytes = await fixture.build();
    const start = now();
    const result = await subject.reader.read({ bytes, kind: fixture.kind });
    const milliseconds = Math.round(now() - start);
    const score = scoreResult(result, fixture.expected);
    for (const field of HEADER_FIELDS) {
      addOutcome(
        header[field],
        score.header[field],
        fixture.expected.header[field],
      );
    }
    for (const field of LINE_FIELDS) {
      addCounts(lineFields[field], score.lineFields[field]);
    }
    addCounts(fields, score.fields);
    expectedLines += score.expectedLines;
    correctLines += score.correctLines;
    totalMilliseconds += milliseconds;
    reports.push({
      id: fixture.id,
      layout: fixture.layout,
      method: result.method,
      milliseconds,
      score,
    });
  }
  return {
    reader: subject.name,
    costPerInvoice: subject.costPerInvoice,
    fixtures: reports,
    header,
    lineFields,
    fields,
    expectedLines,
    correctLines,
    totalMilliseconds,
  };
}

export interface BaselineEntry {
  correctFields: number;
  expectedFields: number;
  wrongFields: number;
  correctLines: number;
  expectedLines: number;
}

/** What the CI check keeps: per fixture, how many values and lines were right. Times vary. */
export interface Baseline {
  reader: string;
  fixtures: Record<string, BaselineEntry>;
}

const ENTRY_KEYS = [
  "correctFields",
  "expectedFields",
  "wrongFields",
  "correctLines",
  "expectedLines",
] as const;

export function toBaseline(report: AccuracyReport): Baseline {
  const fixtures: Baseline["fixtures"] = {};
  for (const f of report.fixtures) {
    fixtures[f.id] = {
      correctFields: f.score.fields.correct,
      expectedFields: f.score.fields.expected,
      wrongFields: f.score.fields.wrong,
      correctLines: f.score.correctLines,
      expectedLines: f.score.expectedLines,
    };
  }
  return { reader: report.reader, fixtures };
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** Checks a parsed baseline file's shape; throws when it isn't one. */
export function parseBaseline(data: unknown): Baseline {
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    throw new Error("The baseline is not an object");
  }
  const { reader, fixtures } = data as Record<string, unknown>;
  if (
    typeof reader !== "string" ||
    typeof fixtures !== "object" ||
    fixtures === null ||
    Array.isArray(fixtures)
  ) {
    throw new Error("The baseline needs a reader name and fixtures");
  }
  const out: Baseline["fixtures"] = {};
  for (const [id, value] of Object.entries(fixtures)) {
    if (typeof value !== "object" || value === null) {
      throw new Error(`Baseline entry ${id} is not valid`);
    }
    const v = value as Record<string, unknown>;
    const entry = {} as BaselineEntry;
    for (const key of ENTRY_KEYS) {
      const n = v[key];
      if (!isCount(n)) throw new Error(`Baseline entry ${id} is not valid`);
      entry[key] = n;
    }
    out[id] = entry;
  }
  return { reader, fixtures: out };
}

/**
 * Where the report is worse than the baseline: fewer correct values or lines, more wrong
 * values, or a fixture added, removed or changed without updating the baseline.
 * Empty when the baseline holds.
 */
export function compareWithBaseline(
  report: AccuracyReport,
  baseline: Baseline,
): string[] {
  const problems: string[] = [];
  const current = toBaseline(report);
  if (current.reader !== baseline.reader) {
    problems.push(
      `the baseline is for ${baseline.reader}, not ${current.reader}`,
    );
  }
  for (const [id, base] of Object.entries(baseline.fixtures)) {
    const now = current.fixtures[id];
    if (!now) {
      problems.push(`${id}: in the baseline but not run`);
      continue;
    }
    if (
      now.expectedFields !== base.expectedFields ||
      now.expectedLines !== base.expectedLines
    ) {
      problems.push(`${id}: the fixture changed; update the baseline`);
      continue;
    }
    if (now.correctFields < base.correctFields) {
      problems.push(
        `${id}: ${now.correctFields} values correct, baseline ${base.correctFields}`,
      );
    }
    if (now.wrongFields > base.wrongFields) {
      problems.push(
        `${id}: ${now.wrongFields} values wrong, baseline ${base.wrongFields}`,
      );
    }
    if (now.correctLines < base.correctLines) {
      problems.push(
        `${id}: ${now.correctLines} lines correct, baseline ${base.correctLines}`,
      );
    }
  }
  for (const id of Object.keys(current.fixtures)) {
    if (!(id in baseline.fixtures)) {
      problems.push(`${id}: not in the baseline; update it`);
    }
  }
  return problems;
}

/** "93.3%", rounded down so a result never looks better than it is. */
export function percent(part: number, whole: number): string {
  if (whole === 0) return "n/a";
  return `${Math.floor((part * 1000) / whole) / 10}%`;
}

function countsRow(name: string, c: Counts): string {
  return `| ${name} | ${c.expected} | ${c.found} | ${c.correct} | ${c.wrong} | ${c.missing} | ${percent(c.correct, c.expected)} |`;
}

/** The report as Markdown, for the console and the committed baseline document. */
export function formatReport(report: AccuracyReport): string {
  const n = report.fixtures.length;
  const average = n === 0 ? 0 : Math.round(report.totalMilliseconds / n);
  const f = report.fields;
  return [
    `Reader: **${report.reader}** · ${n} synthetic invoices · cost per invoice: $${report.costPerInvoice}`,
    "",
    `Values correct: ${f.correct} of ${f.expected} (${percent(f.correct, f.expected)}), ` +
      `wrong: ${f.wrong}, missing: ${f.missing}. ` +
      `Lines fully correct: ${report.correctLines} of ${report.expectedLines} ` +
      `(${percent(report.correctLines, report.expectedLines)}). ` +
      `Average time per invoice: ${average} ms.`,
    "",
    "### Per invoice",
    "",
    "| Fixture | Document | Read as | Values correct | Wrong | Missing | Lines correct | Time (ms) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...report.fixtures.map(
      (x) =>
        `| ${x.id} | ${x.layout} | ${x.method} | ${x.score.fields.correct}/${x.score.fields.expected} | ${x.score.fields.wrong} | ${x.score.fields.missing} | ${x.score.correctLines}/${x.score.expectedLines} | ${x.milliseconds} |`,
    ),
    "",
    "### Per field",
    "",
    "| Field | Expected | Found | Correct | Wrong | Missing | Accuracy |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...HEADER_FIELDS.map((h) => countsRow(h, report.header[h])),
    ...LINE_FIELDS.map((l) => countsRow(`line ${l}`, report.lineFields[l])),
  ].join("\n");
}
