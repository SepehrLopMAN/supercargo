// What each list page offers as a CSV download (docs/roadmap.md, product principle 2): every
// row of the list, not only the page on screen. Money is a decimal string, dates are
// YYYY-MM-DD, quantities are whole numbers.

import type { Invoice } from "@prisma/client";
import { toCsv } from "./csv.ts";
import { itemTitle } from "./item-title.ts";
import { problemOf } from "./load-problem.ts";
import type { LoadProblem, ReportLoadFailure } from "./load-problem.ts";
import { formatAmount } from "./money.ts";
import { deriveReceiving } from "./receiving.ts";
import type { LineReceivingStatus, OrderReceivingStatus } from "./receiving.ts";
import { ShopifyApiError, ShopifyLimitError } from "./shopify/client.ts";
import type {
  PurchaseOrder,
  PurchaseOrderSummary,
} from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

/**
 * Each placed order costs a Shopify read for its shipments, so the download stops past this
 * many orders instead of running for minutes. Small and mid-size stores stay well under it.
 */
export const MAX_CSV_ORDERS = 500;

const ORDER_STATUS: Record<OrderReceivingStatus, string> = {
  draft: "Draft",
  not_received: "Not received",
  partially_received: "Partially received",
  received: "Received",
};

const LINE_STATUS: Record<LineReceivingStatus, string> = {
  none: "Waiting",
  in_transit: "In transit",
  partial: "Partial",
  received: "Received",
};

export const PURCHASE_ORDER_COLUMNS = [
  "Purchase order",
  "Supplier",
  "Date",
  "Order status",
  "Currency",
  "Item",
  "SKU",
  "Supplier SKU",
  "Unit cost",
  "Ordered",
  "Accepted",
  "Rejected",
  "In transit",
  "Not shipped",
  "Extra received",
  "Line status",
] as const;

export interface OrderWithShipments {
  order: PurchaseOrder;
  shipments: readonly Shipment[];
}

/** One row per order line, newest order first as given; an order without lines gets one row. */
export function purchaseOrdersCsv(
  entries: readonly OrderWithShipments[],
): string {
  const rows = entries.flatMap(({ order, shipments }) => {
    const receiving = deriveReceiving(order, [...shipments]);
    const head = [
      order.name,
      order.supplierName,
      (order.orderedAt ?? order.createdAt).slice(0, 10),
      ORDER_STATUS[receiving.status],
      order.currency,
    ];
    if (receiving.lines.length === 0) {
      return [
        [...head, ...PURCHASE_ORDER_COLUMNS.slice(head.length).map(() => null)],
      ];
    }
    return receiving.lines.map((entry) => [
      ...head,
      itemTitle(entry.line.title, entry.line.variantTitle),
      entry.line.sku,
      entry.line.supplierSku,
      entry.line.unitCost ? formatAmount(entry.line.unitCost) : null,
      entry.ordered,
      entry.accepted,
      entry.rejected,
      entry.inTransit,
      entry.notShipped,
      entry.overReceived,
      entry.matchable ? LINE_STATUS[entry.status] : "Product deleted",
    ]);
  });
  return toCsv(PURCHASE_ORDER_COLUMNS, rows);
}

export interface PurchaseOrderCsvSources {
  listSummaries: () => Promise<PurchaseOrderSummary[]>;
  getOrders: (ids: string[]) => Promise<PurchaseOrder[]>;
  listShipments: (purchaseOrderId: string) => Promise<Shipment[]>;
  reportFailure?: ReportLoadFailure;
}

export type CsvLoad =
  { ok: true; csv: string } | { ok: false; problem: LoadProblem };

/**
 * Every purchase order with its lines and receiving, newest first, as CSV. A Shopify failure,
 * or more than MAX_CSV_ORDERS orders, becomes `{ ok: false }`: an incomplete file would look
 * complete in a spreadsheet.
 */
export async function loadPurchaseOrdersCsv(
  sources: PurchaseOrderCsvSources,
): Promise<CsvLoad> {
  let reading = "purchase orders";
  try {
    const all = await sources.listSummaries();
    if (all.length > MAX_CSV_ORDERS) {
      throw new ShopifyLimitError(
        `Purchase orders: ${all.length} is more than ${MAX_CSV_ORDERS} for a CSV download`,
      );
    }
    const newestFirst = [...all].sort((a, b) =>
      (b.orderedAt ?? b.createdAt).localeCompare(a.orderedAt ?? a.createdAt),
    );
    reading = "purchase order lines";
    const byId = new Map(
      (await sources.getOrders(newestFirst.map((o) => o.id))).map((o) => [
        o.id,
        o,
      ]),
    );
    const entries: OrderWithShipments[] = [];
    for (const summary of newestFirst) {
      const order = byId.get(summary.id);
      if (!order) continue;
      reading = `shipments of purchase order ${order.name}`;
      const shipments =
        order.status === "DRAFT" ? [] : await sources.listShipments(order.id);
      entries.push({ order, shipments });
    }
    return { ok: true, csv: purchaseOrdersCsv(entries) };
  } catch (error) {
    if (error instanceof ShopifyApiError) {
      sources.reportFailure?.(reading, error);
      return { ok: false, problem: problemOf(error) };
    }
    throw error;
  }
}

export const SUPPLIER_COLUMNS = [
  "Supplier",
  "Email",
  "Lead time (days)",
  "Other spellings",
] as const;

export interface SupplierForCsv {
  name: string;
  email: string | null;
  leadTimeDays: number | null;
  aliases: readonly { name: string }[];
}

/** The saved suppliers, in the order given; other spellings joined with "; ". */
export function suppliersCsv(suppliers: readonly SupplierForCsv[]): string {
  return toCsv(
    SUPPLIER_COLUMNS,
    suppliers.map((s) => [
      s.name,
      s.email,
      s.leadTimeDays,
      s.aliases.length === 0 ? null : s.aliases.map((a) => a.name).join("; "),
    ]),
  );
}

export const INVOICE_COLUMNS = [
  "Purchase order",
  "File",
  "File type",
  "Status",
  "Uploaded on",
  "Invoice number",
  "Invoice date",
  "Currency",
  "Subtotal",
  "Tax",
  "Shipping",
  "Total",
  "Approved on",
  "File deleted on",
] as const;

const INVOICE_STATUS: Record<string, string> = {
  uploaded: "Uploaded",
  read: "Read",
  reviewed: "Reviewed",
  approved: "Approved",
};

function day(date: Date | null): string | null {
  return date === null ? null : date.toISOString().slice(0, 10);
}

type InvoiceForCsv = Pick<
  Invoice,
  | "purchaseOrderName"
  | "fileName"
  | "fileType"
  | "status"
  | "createdAt"
  | "invoiceNo"
  | "invoiceDate"
  | "currency"
  | "subtotal"
  | "tax"
  | "shipping"
  | "total"
  | "approvedAt"
  | "fileDeletedAt"
>;

/** Every invoice with its status and the values read from it, in the order given. */
export function invoicesCsv(invoices: readonly InvoiceForCsv[]): string {
  return toCsv(
    INVOICE_COLUMNS,
    invoices.map((i) => [
      i.purchaseOrderName,
      i.fileName,
      i.fileType.toUpperCase(),
      INVOICE_STATUS[i.status] ?? i.status,
      day(i.createdAt),
      i.invoiceNo,
      i.invoiceDate,
      i.currency,
      i.subtotal,
      i.tax,
      i.shipping,
      i.total,
      day(i.approvedAt),
      day(i.fileDeletedAt),
    ]),
  );
}
