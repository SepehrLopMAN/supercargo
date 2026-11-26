// Synthetic invoices with known answers for the reader accuracy harness. Every supplier,
// product and number here is made up.

import type { HeaderField, LineField } from "../invoice-reader/types.ts";

export interface SyntheticLine {
  description: string;
  /** Text printed on a second line under the description in PDF layouts that wrap. */
  wrap?: string;
  supplierSku: string | null;
  quantity: string;
  unitPrice: string;
  lineTotal: string;
}

export interface SyntheticInvoice {
  id: string;
  supplier: string;
  invoiceNumber: string;
  /** ISO date. */
  invoiceDate: string;
  currency: string;
  lines: SyntheticLine[];
  subtotal: string;
  tax: string | null;
  /** The tax row's label, e.g. "VAT 20%". */
  taxLabel: string;
  shipping: string | null;
  total: string;
}

/** The answer the reader should give for a field: null when the invoice does not have it. */
export type ExpectedHeader = Record<HeaderField, string | null>;
export type ExpectedLine = Record<LineField, string | null>;

export function expectedHeader(invoice: SyntheticInvoice): ExpectedHeader {
  return {
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate,
    currency: invoice.currency,
    subtotal: invoice.subtotal,
    tax: invoice.tax,
    shipping: invoice.shipping,
    total: invoice.total,
  };
}

export function fullDescription(line: SyntheticLine): string {
  return line.wrap ? `${line.description} ${line.wrap}` : line.description;
}

export function expectedLines(
  invoice: SyntheticInvoice,
  options: { withSku: boolean },
): ExpectedLine[] {
  return invoice.lines.map((line) => ({
    description: fullDescription(line),
    supplierSku: options.withSku ? line.supplierSku : null,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    lineTotal: line.lineTotal,
  }));
}

export const INVOICES: SyntheticInvoice[] = [
  {
    id: "jars-eur",
    supplier: "Synthetic Glassworks",
    invoiceNumber: "INV-1001",
    invoiceDate: "2026-11-03",
    currency: "EUR",
    lines: [
      {
        description: "Glass jar 250ml",
        wrap: "(clear, food safe)",
        supplierSku: "GJ-250",
        quantity: "12",
        unitPrice: "2.55",
        lineTotal: "30.60",
      },
      {
        description: "Metal lid 63mm",
        supplierSku: "LID-63",
        quantity: "24",
        unitPrice: "0.40",
        lineTotal: "9.60",
      },
      {
        description: "Paper label roll",
        supplierSku: "LBL-01",
        quantity: "2",
        unitPrice: "7.50",
        lineTotal: "15.00",
      },
    ],
    subtotal: "55.20",
    tax: "11.04",
    taxLabel: "VAT 20%",
    shipping: "5.00",
    total: "71.24",
  },
  {
    id: "candles-usd",
    supplier: "Example Wax Supply",
    invoiceNumber: "SO-20417",
    invoiceDate: "2026-10-04",
    currency: "USD",
    lines: [
      {
        description: "Soy wax flakes 10lb",
        supplierSku: "WX-10",
        quantity: "6",
        unitPrice: "18.25",
        lineTotal: "109.50",
      },
      {
        description: "Cotton wick 6in",
        supplierSku: "WK-6",
        quantity: "500",
        unitPrice: "0.05",
        lineTotal: "25.00",
      },
      {
        description: "Amber tin 8oz",
        supplierSku: "TN-8A",
        quantity: "48",
        unitPrice: "0.85",
        lineTotal: "40.80",
      },
      {
        description: "Fragrance oil lavender",
        supplierSku: "FO-LAV",
        quantity: "4",
        unitPrice: "12.40",
        lineTotal: "49.60",
      },
      {
        description: "Warning label sheet",
        supplierSku: "WL-1",
        quantity: "10",
        unitPrice: "1.10",
        lineTotal: "11.00",
      },
    ],
    subtotal: "235.90",
    tax: "18.87",
    taxLabel: "Sales tax 8%",
    shipping: null,
    total: "254.77",
  },
  {
    id: "textiles-gbp",
    supplier: "Sample Mills",
    invoiceNumber: "A-7730",
    invoiceDate: "2026-09-30",
    currency: "GBP",
    lines: [
      {
        description: "Organic tee white M",
        supplierSku: "TW-M",
        quantity: "120",
        unitPrice: "4.20",
        lineTotal: "504.00",
      },
      {
        description: "Organic tee white L",
        supplierSku: "TW-L",
        quantity: "150",
        unitPrice: "4.20",
        lineTotal: "630.00",
      },
      {
        description: "Organic tee black M",
        supplierSku: "TB-M",
        quantity: "100",
        unitPrice: "4.35",
        lineTotal: "435.00",
      },
      {
        description: "Tote bag natural",
        supplierSku: "TOTE-N",
        quantity: "300",
        unitPrice: "1.95",
        lineTotal: "585.00",
      },
      {
        description: "Hoodie grey XL",
        supplierSku: "HG-XL",
        quantity: "40",
        unitPrice: "11.80",
        lineTotal: "472.00",
      },
      {
        description: "Woven neck label",
        supplierSku: "NL-W",
        quantity: "1000",
        unitPrice: "0.08",
        lineTotal: "80.00",
      },
    ],
    subtotal: "2706.00",
    tax: "541.20",
    taxLabel: "VAT",
    shipping: "35.00",
    total: "3282.20",
  },
  {
    id: "coffee-eur",
    supplier: "Fictional Roasters",
    invoiceNumber: "RE-2026-118",
    invoiceDate: "2026-11-21",
    currency: "EUR",
    lines: [
      {
        description: "Espresso blend 1kg",
        supplierSku: "ESP-1",
        quantity: "20",
        unitPrice: "16.90",
        lineTotal: "338.00",
      },
      {
        description: "Filter roast 250g",
        supplierSku: "FIL-250",
        quantity: "60",
        unitPrice: "5.45",
        lineTotal: "327.00",
      },
      {
        description: "Valve bag kraft",
        supplierSku: "BAG-K",
        quantity: "200",
        unitPrice: "0.32",
        lineTotal: "64.00",
      },
      {
        description: "Decaf 500g",
        supplierSku: "DEC-500",
        quantity: "8",
        unitPrice: "9.75",
        lineTotal: "78.00",
      },
    ],
    subtotal: "807.00",
    tax: "56.49",
    taxLabel: "MwSt 7%",
    shipping: "12.50",
    total: "875.99",
  },
];

export function invoiceById(id: string): SyntheticInvoice {
  const invoice = INVOICES.find((i) => i.id === id);
  if (!invoice) throw new Error(`No synthetic invoice ${id}`);
  return invoice;
}
