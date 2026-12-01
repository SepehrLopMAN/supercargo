// Builds the home page: the short list of things that need the merchant.
//
// Suppliers without an email address, invoices waiting to be read, reviewed or approved, and
// purchase orders that were placed but have not fully arrived. Open orders of any age are found a few at a time (see
// open-orders.ts); the receiving state is worked out by the same code as the purchase orders
// page, so both pages agree on what "received" means.

import type { LoadProblem } from "./load-problem.ts";
import { loadOpenOrders } from "./open-orders.ts";
import type {
  OpenOrder,
  OpenOrderSources,
  OpenOrdersResult,
} from "./open-orders.ts";
import { lacksEmail } from "./suppliers-page.ts";

export type { OpenOrder };

/** How many suppliers without an email the home page lists before it points to the full list. */
export const SUPPLIERS_SHOWN = 10;

/** The part of a saved supplier this page needs. */
export interface SupplierSummary {
  id: string;
  name: string;
  email: string | null;
}

/** How many invoices waiting for the merchant the home page lists. */
export const INVOICES_SHOWN = 10;

/** The part of an invoice not approved yet that this page needs. */
export interface InvoiceSummary {
  id: string;
  status: string;
  purchaseOrderName: string;
  fileName: string;
  createdAt: Date;
}

export interface WaitingInvoices {
  /** Oldest first, at most INVOICES_SHOWN. */
  invoices: InvoiceSummary[];
  /** How many invoices are waiting, including the ones not listed. */
  total: number;
}

export interface InvoiceNeedingAttention {
  id: string;
  purchaseOrderName: string;
  fileName: string;
  /** Uploaded on, YYYY-MM-DD (UTC). */
  uploadedOn: string;
  /** What the merchant does next. */
  next: string;
}

const NEXT_STEP: Record<string, string> = {
  uploaded: "Read the invoice",
  read: "Decide on the differences",
  reviewed: "Ready to approve",
};

export interface SupplierNeedingEmail {
  id: string;
  name: string;
}

export interface HomePage {
  /** No supplier is saved yet, so there is nothing to check emails on. */
  noSuppliers: boolean;
  /** The first `SUPPLIERS_SHOWN` suppliers without an email, in the order they were given. */
  suppliersMissingEmail: SupplierNeedingEmail[];
  /** How many suppliers have no email, including the ones not listed. */
  suppliersMissingEmailTotal: number;
  /** Invoices not approved yet, oldest first, with the step they wait for. */
  invoicesWaiting: InvoiceNeedingAttention[];
  /** How many invoices are waiting, including the ones not listed. */
  invoicesWaitingTotal: number;
  /** Placed orders still waiting for stock, newest first. */
  openOrders: OpenOrder[];
  /** How many placed purchase orders have a known receiving state. */
  ordersChecked: number;
  /** Placed purchase orders not checked yet. Above zero, "no open orders" is not known. */
  ordersUnchecked: number;
  /** Set when purchase orders could not be read. `openOrders` is then empty, not known to be empty. */
  ordersProblem: LoadProblem | null;
  /**
   * Nothing that was checked needs the merchant, and nothing failed. Some orders may still
   * be unchecked (`ordersUnchecked`), so the page must not call this "all clear" on its own.
   */
  nothingFound: boolean;
}

/** Turns the saved suppliers, the waiting invoices and the open-order check into the home page. */
export function buildHomePage(
  suppliers: readonly SupplierSummary[],
  orders: OpenOrdersResult,
  invoices: WaitingInvoices = { invoices: [], total: 0 },
): HomePage {
  const missingEmail = suppliers.filter(lacksEmail);
  const openOrders = orders.ok ? orders.openOrders : [];

  const noSuppliers = suppliers.length === 0;
  const ordersProblem = orders.ok ? null : orders.problem;
  const ordersChecked = orders.ok ? orders.checked : 0;
  return {
    noSuppliers,
    suppliersMissingEmail: missingEmail
      .slice(0, SUPPLIERS_SHOWN)
      .map((supplier) => ({ id: supplier.id, name: supplier.name })),
    suppliersMissingEmailTotal: missingEmail.length,
    invoicesWaiting: invoices.invoices.slice(0, INVOICES_SHOWN).map((invoice) => ({
      id: invoice.id,
      purchaseOrderName: invoice.purchaseOrderName,
      fileName: invoice.fileName,
      uploadedOn: invoice.createdAt.toISOString().slice(0, 10),
      next: NEXT_STEP[invoice.status] ?? "Open the invoice",
    })),
    invoicesWaitingTotal: Math.max(invoices.total, invoices.invoices.length),
    openOrders,
    ordersChecked,
    ordersUnchecked: orders.ok ? orders.unchecked : 0,
    ordersProblem,
    nothingFound:
      !noSuppliers &&
      missingEmail.length === 0 &&
      invoices.total === 0 &&
      invoices.invoices.length === 0 &&
      openOrders.length === 0 &&
      ordersProblem === null,
  };
}

export interface HomeSources {
  listSuppliers: () => Promise<SupplierSummary[]>;
  /** Invoices not approved yet, oldest first, at most `limit`, with the full count. */
  listWaitingInvoices: (limit: number) => Promise<WaitingInvoices>;
  orders: OpenOrderSources;
}

/**
 * Loads the home page. The supplier and invoice reads and the open-order check run side by side. A Shopify
 * failure in the check becomes `ordersProblem`; the supplier half is still built.
 */
export async function loadHomePage(sources: HomeSources): Promise<HomePage> {
  const [suppliers, invoices, orders] = await Promise.all([
    sources.listSuppliers(),
    sources.listWaitingInvoices(INVOICES_SHOWN),
    loadOpenOrders(sources.orders),
  ]);
  return buildHomePage(suppliers, orders, invoices);
}
