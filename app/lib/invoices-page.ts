// Data and form handling for the invoices page: the list of uploaded invoices, the purchase
// orders an invoice can be attached to, and the upload and delete forms.

import type { Invoice } from "@prisma/client";
import { FILE_ERRORS, MAX_INVOICE_FILE_BYTES } from "./invoice-file.ts";
import { readFromShopify } from "./load-problem.ts";
import type {
  LoadProblem,
  ReportLoadFailure,
  ShopifyRead,
} from "./load-problem.ts";
import { NotFoundError, ValidationError } from "./shop-data.ts";
import type { InvoiceStatus, ShopData } from "./shop-data.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";

/**
 * The most a whole upload request may carry: the file plus room for the multipart framing and
 * the other fields. The file itself is checked against MAX_INVOICE_FILE_BYTES afterwards.
 */
export const MAX_UPLOAD_REQUEST_BYTES = MAX_INVOICE_FILE_BYTES + 64 * 1024;

export interface PurchaseOrderChoice {
  id: string;
  /** e.g. "#PO12 · Kestrel Supply · 2026-11-02", with "(draft)" for a draft. */
  label: string;
}

export interface InvoiceRow {
  id: string;
  purchaseOrderName: string;
  fileName: string;
  /** "PDF", "CSV", "XLSX", "PNG" or "JPEG". */
  fileType: string;
  fileSize: string;
  status: InvoiceStatus | "unknown";
  /** YYYY-MM-DD in UTC. */
  uploadedOn: string;
  /** Set once the file was deleted under the retention rule; the row stays. */
  fileDeletedOn: string | null;
  canDelete: boolean;
}

export interface InvoicesPage {
  invoices: InvoiceRow[];
  orders: ShopifyRead<PurchaseOrderChoice[]>;
}

export interface InvoicesPageSources {
  listInvoices: () => Promise<Invoice[]>;
  listOrders: () => Promise<PurchaseOrder[]>;
  /** Applies the retention rule for this shop before the list is read. */
  deleteExpiredFiles: () => Promise<number>;
  reportFailure?: ReportLoadFailure;
}

const STATUSES: readonly InvoiceStatus[] = [
  "uploaded",
  "read",
  "reviewed",
  "approved",
];

/** "820 bytes", "14 KB", "2.4 MB". Display only. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function day(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function toInvoiceRow(invoice: Invoice): InvoiceRow {
  const status = (STATUSES as readonly string[]).includes(invoice.status)
    ? (invoice.status as InvoiceStatus)
    : "unknown";
  return {
    id: invoice.id,
    purchaseOrderName: invoice.purchaseOrderName,
    fileName: invoice.fileName,
    fileType: invoice.fileType.toUpperCase(),
    fileSize: formatFileSize(invoice.fileSize),
    status,
    uploadedOn: day(invoice.createdAt),
    fileDeletedOn: invoice.fileDeletedAt ? day(invoice.fileDeletedAt) : null,
    canDelete: status !== "approved",
  };
}

/** Newest order first, each labelled with its supplier and date. */
export function orderChoices(
  orders: readonly PurchaseOrder[],
): PurchaseOrderChoice[] {
  const date = (order: PurchaseOrder) => order.orderedAt ?? order.createdAt;
  return [...orders]
    .sort((a, b) => date(b).localeCompare(date(a)))
    .map((order) => ({
      id: order.id,
      label: [
        order.name,
        order.supplierName,
        date(order).slice(0, 10) + (order.status === "DRAFT" ? " (draft)" : ""),
      ]
        .filter((part): part is string => Boolean(part))
        .join(" · "),
    }));
}

export async function loadInvoicesPage(
  sources: InvoicesPageSources,
): Promise<InvoicesPage> {
  await sources.deleteExpiredFiles();
  const [invoices, orders] = await Promise.all([
    sources.listInvoices(),
    readFromShopify(
      "purchase orders",
      async () => orderChoices(await sources.listOrders()),
      sources.reportFailure,
    ),
  ]);
  return { invoices: invoices.map(toInvoiceRow), orders };
}

export type UploadField = "purchaseOrderId" | "file" | "form";

export type UploadResult =
  | { ok: true; invoiceId: string }
  | {
      ok: false;
      values: { purchaseOrderId: string };
      errors: Partial<Record<UploadField, string>>;
      /** Set when the purchase orders could not be read to check the choice. */
      problem?: LoadProblem;
    };

/** The answer to an upload whose request body was over MAX_UPLOAD_REQUEST_BYTES. */
export const TOO_LARGE_RESULT: UploadResult = {
  ok: false,
  values: { purchaseOrderId: "" },
  errors: { file: FILE_ERRORS.tooLarge },
};

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Validates the upload form and stores the invoice. The chosen purchase order must be one of
 * the store's orders in Shopify; its name is kept with the invoice.
 */
export async function uploadInvoiceFromForm(
  data: Pick<ShopData, "invoices">,
  form: FormData,
  listOrders: () => Promise<PurchaseOrder[]>,
  reportFailure?: ReportLoadFailure,
): Promise<UploadResult> {
  const purchaseOrderId = text(form, "purchaseOrderId");
  const file = form.get("file");
  const values = { purchaseOrderId };
  const errors: Partial<Record<UploadField, string>> = {};
  if (purchaseOrderId.length === 0)
    errors.purchaseOrderId = "Choose a purchase order";
  if (!(file instanceof File) || file.size === 0) {
    errors.file =
      file instanceof File && file.name.length > 0
        ? FILE_ERRORS.empty
        : "Choose a file to upload";
  } else if (file.size > MAX_INVOICE_FILE_BYTES) {
    errors.file = FILE_ERRORS.tooLarge;
  }
  if (Object.keys(errors).length > 0 || !(file instanceof File)) {
    return { ok: false, values, errors };
  }

  const orders = await readFromShopify(
    "purchase orders",
    listOrders,
    reportFailure,
  );
  if (!orders.ok) {
    return {
      ok: false,
      values,
      errors: {
        form: "The purchase order could not be checked with Shopify, so the invoice was not saved. Try again.",
      },
      problem: orders.problem,
    };
  }
  const order = orders.value.find((entry) => entry.id === purchaseOrderId);
  if (!order) {
    return {
      ok: false,
      values,
      errors: {
        purchaseOrderId:
          "This purchase order was not found in Shopify. Reload the page and choose again.",
      },
    };
  }

  try {
    const invoice = await data.invoices.upload({
      purchaseOrderId: order.id,
      purchaseOrderName: order.name,
      fileName: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
    return { ok: true, invoiceId: invoice.id };
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    const field: UploadField =
      error.field === "file" ? "file" : "purchaseOrderId";
    return { ok: false, values, errors: { [field]: error.message } };
  }
}

export type DeleteResult = { ok: true } | { ok: false; error: string };

export async function deleteInvoiceFromForm(
  data: Pick<ShopData, "invoices">,
  form: FormData,
): Promise<DeleteResult> {
  const id = text(form, "invoiceId");
  try {
    if (id.length === 0) throw new NotFoundError("Invoice");
    await data.invoices.remove(id);
    return { ok: true };
  } catch (error) {
    if (error instanceof NotFoundError) {
      return {
        ok: false,
        error: "This invoice no longer exists. Reload the page.",
      };
    }
    if (error instanceof ValidationError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
