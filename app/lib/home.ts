// Builds the home page: the short list of things that need the merchant.
//
// First version: suppliers without an email address, and purchase orders that were placed but
// have not fully arrived. The receiving state comes from the purchase orders page's own loader,
// so both pages always agree on what "received" means.

import type { LoadProblem } from "./load-problem.ts";
import { loadPurchaseOrdersPage } from "./purchase-orders-page.ts";
import type {
  PurchaseOrderRow,
  PurchaseOrderSources,
  PurchaseOrdersPage,
} from "./purchase-orders-page.ts";
import { lacksEmail } from "./suppliers-page.ts";

/** How many suppliers without an email the home page lists before it points to the full list. */
export const SUPPLIERS_SHOWN = 10;

/** The part of a saved supplier this page needs. */
export interface SupplierSummary {
  id: string;
  name: string;
  email: string | null;
}

export interface SupplierNeedingEmail {
  id: string;
  name: string;
}

export interface OpenOrder {
  id: string;
  name: string;
  supplierName: string | null;
  /** YYYY-MM-DD: the day the order was placed. */
  date: string;
  status: "not_received" | "partially_received";
  totals: PurchaseOrderRow["totals"];
}

export interface HomePage {
  /** No supplier is saved yet, so there is nothing to check emails on. */
  noSuppliers: boolean;
  /** The first `SUPPLIERS_SHOWN` suppliers without an email, in the order they were given. */
  suppliersMissingEmail: SupplierNeedingEmail[];
  /** How many suppliers have no email, including the ones not listed. */
  suppliersMissingEmailTotal: number;
  /** Placed orders still waiting for stock, in the order they were given. */
  openOrders: OpenOrder[];
  /** How many purchase orders were looked at: the newest ones. */
  ordersChecked: number;
  /** Older purchase orders that were not looked at. Above zero, "no open orders" is not known. */
  ordersUnchecked: number;
  /** Set when purchase orders could not be read. `openOrders` is then empty, not known to be empty. */
  ordersProblem: LoadProblem | null;
  /**
   * Nothing that was checked needs the merchant, and nothing failed. Older orders may still
   * be unchecked (`ordersUnchecked`), so the page must not call this "all clear" on its own.
   */
  nothingFound: boolean;
}

/**
 * True when a placed order still has stock to come that the app can follow.
 *
 * Only lines that can be matched to shipments count. A line whose product was deleted can
 * never be matched, and an order without quantities has nothing to receive: listing either
 * would keep the order on the home page forever.
 */
function waitingForStock(order: PurchaseOrderRow): boolean {
  if (order.status === "draft") return false;
  return order.lines.some(
    (line) =>
      line.matchable &&
      line.ordered > 0 &&
      line.accepted + line.rejected < line.ordered,
  );
}

/**
 * Turns the saved suppliers and the newest page of purchase orders into the home page.
 *
 * A draft order has not been sent to the supplier and a received order is finished, so neither
 * is listed.
 */
export function buildHomePage(
  suppliers: readonly SupplierSummary[],
  orders: PurchaseOrdersPage,
): HomePage {
  const missingEmail = suppliers.filter(lacksEmail);

  const openOrders: OpenOrder[] = orders.ok
    ? orders.orders.filter(waitingForStock).map((order) => ({
        id: order.id,
        name: order.name,
        supplierName: order.supplierName,
        date: order.date,
        status:
          order.status === "partially_received"
            ? "partially_received"
            : "not_received",
        totals: order.totals,
      }))
    : [];

  const noSuppliers = suppliers.length === 0;
  const ordersProblem = orders.ok ? null : orders.problem;
  const ordersChecked = orders.ok ? orders.orders.length : 0;
  return {
    noSuppliers,
    suppliersMissingEmail: missingEmail
      .slice(0, SUPPLIERS_SHOWN)
      .map((supplier) => ({ id: supplier.id, name: supplier.name })),
    suppliersMissingEmailTotal: missingEmail.length,
    openOrders,
    ordersChecked,
    ordersUnchecked: orders.ok
      ? Math.max(orders.totalOrders - ordersChecked, 0)
      : 0,
    ordersProblem,
    nothingFound:
      !noSuppliers &&
      missingEmail.length === 0 &&
      openOrders.length === 0 &&
      ordersProblem === null,
  };
}

export interface HomeSources {
  listSuppliers: () => Promise<SupplierSummary[]>;
  /** The same reads the purchase orders page uses. */
  orders: PurchaseOrderSources;
}

/**
 * Loads the home page. The supplier read and the purchase order read run side by side.
 *
 * Purchase orders come from `loadPurchaseOrdersPage`, always its first page: the newest
 * orders. A Shopify failure there becomes `ordersProblem`; the supplier half is still built.
 */
export async function loadHomePage(sources: HomeSources): Promise<HomePage> {
  const [suppliers, orders] = await Promise.all([
    sources.listSuppliers(),
    loadPurchaseOrdersPage(sources.orders, 1),
  ]);
  return buildHomePage(suppliers, orders);
}
