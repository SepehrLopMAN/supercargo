// From what a reader read to what `match()` compares. The review screen does this with the
// merchant's corrections; this is the same conversion without them.

import type { InvoiceInput } from "../invoice-match.ts";
import type { ReadResult } from "./types.ts";

export function toInvoiceInput(result: ReadResult): InvoiceInput {
  const { values } = result.header;
  return {
    currency: values.currency,
    subtotal: values.subtotal,
    tax: values.tax,
    shipping: values.shipping,
    total: values.total,
    lines: result.lines.map((line, index) => ({
      id: `line-${index + 1}`,
      description: line.values.description,
      supplierSku: line.values.supplierSku,
      quantity: line.values.quantity,
      unitPrice: line.values.unitPrice,
      lineTotal: line.values.lineTotal,
    })),
  };
}
