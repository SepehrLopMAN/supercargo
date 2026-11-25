// A reader that returns a fixed result, for tests and for developing the review screen
// without real documents.

import type {
  InvoiceFile,
  InvoiceReader,
  ReadOptions,
  ReadResult,
} from "./types.ts";

export interface FakeInvoiceReader extends InvoiceReader {
  /** Every call made, in order. */
  calls: { file: InvoiceFile; options: ReadOptions }[];
}

export function fakeInvoiceReader(
  result:
    ReadResult | ((file: InvoiceFile, options: ReadOptions) => ReadResult),
): FakeInvoiceReader {
  const calls: FakeInvoiceReader["calls"] = [];
  return {
    calls,
    async read(file, options = {}) {
      calls.push({ file, options });
      const out = typeof result === "function" ? result(file, options) : result;
      // A copy, so a caller changing the result does not change the next one.
      return structuredClone(out);
    },
  };
}
