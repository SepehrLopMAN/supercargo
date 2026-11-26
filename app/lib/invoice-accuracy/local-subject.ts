// The reader the committed baseline is measured on, and where the baseline lives.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { localInvoiceReader } from "../invoice-reader/local.ts";
import { parseBaseline } from "./harness.ts";
import type { Baseline, ReaderUnderTest } from "./harness.ts";

/** The default reader: runs inside the app, so reading an invoice costs nothing. */
export function localSubject(): ReaderUnderTest {
  return { name: "local", reader: localInvoiceReader(), costPerInvoice: "0" };
}

export const BASELINE_JSON = fileURLToPath(
  new URL(
    "../../../docs/testing/invoice-accuracy-baseline.json",
    import.meta.url,
  ),
);
export const BASELINE_REPORT = fileURLToPath(
  new URL("../../../docs/testing/invoice-accuracy.md", import.meta.url),
);

export async function loadBaseline(): Promise<Baseline> {
  return parseBaseline(JSON.parse(await readFile(BASELINE_JSON, "utf8")));
}
