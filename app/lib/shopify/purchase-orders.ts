// Purchase orders (Shopify's native inventory purchase orders). Read-only: the API has no
// mutations for them.
//
// Note: a purchase order's status is only DRAFT or ORDERED. Whether it has been received is
// not on the order; it is derived from shipments (see shipments.ts).

import type {
  PurchaseOrderLinesQuery,
  PurchaseOrderSummariesQuery,
  PurchaseOrderSuppliersQuery,
  PurchaseOrdersByIdQuery,
  PurchaseOrdersQuery,
} from "../../types/admin.generated.d.ts";
import {
  ShopifyResponseError,
  chunk,
  fetchAll,
  nextCursor,
  runQuery,
  toMoney,
  toVariantTitle,
} from "./client.ts";
import type { AdminGraphql, Money, RunOptions } from "./client.ts";

// Page sizes keep the requested query cost under Shopify's 1,000-point single-query limit:
// roughly ORDERS_PER_PAGE × (LINES_PER_ORDER + 2).
const ORDERS_PER_PAGE = 20;
const LINES_PER_ORDER = 40;
const LINES_PER_PAGE = 100;

const PURCHASE_ORDERS = `#graphql
  query PurchaseOrders($first: Int!, $after: String, $lines: Int!) {
    inventoryPurchaseOrders(first: $first, after: $after) {
      nodes {
        id
        name
        status
        currency
        dateCreated
        orderedAt
        origin {
          supplierName
        }
        lineItems(first: $lines) {
          nodes {
            id
            title
            variantTitle
            supplierSku
            totalQuantity
            unitCost {
              amount
              currencyCode
            }
            inventoryItem {
              id
              sku
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

const PURCHASE_ORDER_LINES = `#graphql
  query PurchaseOrderLines($id: ID!, $first: Int!, $after: String) {
    inventoryPurchaseOrder(id: $id) {
      lineItems(first: $first, after: $after) {
        nodes {
          id
          title
          variantTitle
          supplierSku
          totalQuantity
          unitCost {
            amount
            currencyCode
          }
          inventoryItem {
            id
            sku
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

// The same fields as PURCHASE_ORDERS, for orders chosen by ID. At most ORDERS_PER_PAGE IDs per
// query, so the requested cost stays as low as one page of the list.
const PURCHASE_ORDERS_BY_ID = `#graphql
  query PurchaseOrdersById($ids: [ID!]!, $lines: Int!) {
    nodes(ids: $ids) {
      ... on InventoryPurchaseOrder {
        id
        name
        status
        currency
        dateCreated
        orderedAt
        origin {
          supplierName
        }
        lineItems(first: $lines) {
          nodes {
            id
            title
            variantTitle
            supplierSku
            totalQuantity
            unitCost {
              amount
              currencyCode
            }
            inventoryItem {
              id
              sku
            }
          }
          pageInfo {
            hasNextPage
            endCursor
          }
        }
      }
    }
  }
`;

export type PurchaseOrderStatus = "DRAFT" | "ORDERED";

export interface PurchaseOrderLine {
  id: string;
  title: string | null;
  /** Null for a product without options: Shopify's "Default Title" placeholder is not kept. */
  variantTitle: string | null;
  supplierSku: string | null;
  /** Null when the product was deleted after the order was made. */
  inventoryItemId: string | null;
  /** The item's own SKU in Shopify now (not when the order was made). Null when it has none. */
  sku: string | null;
  quantity: number;
  unitCost: Money | null;
}

export interface PurchaseOrder {
  id: string;
  name: string;
  status: PurchaseOrderStatus;
  currency: string;
  supplierName: string | null;
  createdAt: string;
  orderedAt: string | null;
  lines: PurchaseOrderLine[];
}

type OrderNode =
  PurchaseOrdersQuery["inventoryPurchaseOrders"]["nodes"][number];
type LineNode = OrderNode["lineItems"]["nodes"][number];

function toLine(node: LineNode): PurchaseOrderLine {
  return {
    id: node.id,
    title: node.title ?? null,
    variantTitle: toVariantTitle(node.variantTitle),
    supplierSku: node.supplierSku ?? null,
    inventoryItemId: node.inventoryItem?.id ?? null,
    sku: node.inventoryItem?.sku?.trim() || null,
    quantity: node.totalQuantity,
    unitCost: toMoney(node.unitCost, `Purchase order line ${node.id}`),
  };
}

/** An order node as both order queries return it, with its first page of lines. */
interface OrderWithFirstLines {
  id: string;
  name: string;
  status: PurchaseOrderStatus;
  currency: string;
  dateCreated: string;
  orderedAt?: string | null;
  origin?: { supplierName?: string | null } | null;
  lineItems: {
    nodes: LineNode[];
    pageInfo: { hasNextPage: boolean; endCursor?: string | null };
  };
}

/** Completes an order's lines with follow-up queries when the first page did not hold them all. */
async function withAllLines(
  graphql: AdminGraphql,
  node: OrderWithFirstLines,
  options: RunOptions,
): Promise<PurchaseOrder> {
  const lineNodes: LineNode[] = [...node.lineItems.nodes];
  if (node.lineItems.pageInfo.hasNextPage) {
    const rest = await fetchAll<LineNode>(
      `Lines of purchase order ${node.name}`,
      async (after) => {
        const data = await runQuery<PurchaseOrderLinesQuery>(
          graphql,
          PURCHASE_ORDER_LINES,
          { id: node.id, first: LINES_PER_PAGE, after },
          options,
        );
        return data.inventoryPurchaseOrder?.lineItems;
      },
      {
        after: nextCursor(
          `Lines of purchase order ${node.name}`,
          node.lineItems.pageInfo,
        ),
      },
    );
    lineNodes.push(...rest);
  }
  return {
    ...toSummary(node),
    lines: lineNodes.map(toLine),
  };
}

function toSummary(node: Omit<OrderWithFirstLines, "lineItems">) {
  return {
    id: node.id,
    name: node.name,
    status: node.status,
    currency: node.currency,
    supplierName: node.origin?.supplierName ?? null,
    createdAt: node.dateCreated,
    orderedAt: node.orderedAt ?? null,
  };
}

/**
 * Every purchase order with all of its lines, in Shopify's default order. Orders with more
 * lines than fit in the list query get their remaining lines from follow-up queries.
 *
 * Costs a query per 20 orders. Pages that only need to choose orders use
 * `listPurchaseOrderSummaries`, then `getPurchaseOrders` for the chosen ones.
 */
export async function listPurchaseOrders(
  graphql: AdminGraphql,
  options: RunOptions = {},
): Promise<PurchaseOrder[]> {
  const nodes = await fetchAll("Purchase orders", async (after) => {
    const data = await runQuery<PurchaseOrdersQuery>(
      graphql,
      PURCHASE_ORDERS,
      { first: ORDERS_PER_PAGE, after, lines: LINES_PER_ORDER },
      options,
    );
    return data.inventoryPurchaseOrders;
  });

  const orders: PurchaseOrder[] = [];
  for (const node of nodes) {
    orders.push(await withAllLines(graphql, node, options));
  }
  return orders;
}

/**
 * The given purchase orders with all of their lines, in the order of `ids`. An ID that is not
 * a purchase order of the store (deleted since it was listed) is left out. Costs a query per
 * 20 orders, plus follow-ups for orders with more than 40 lines.
 */
export async function getPurchaseOrders(
  graphql: AdminGraphql,
  ids: readonly string[],
  options: RunOptions = {},
): Promise<PurchaseOrder[]> {
  const orders: PurchaseOrder[] = [];
  for (const batch of chunk(ids, ORDERS_PER_PAGE)) {
    const data = await runQuery<PurchaseOrdersByIdQuery>(
      graphql,
      PURCHASE_ORDERS_BY_ID,
      { ids: batch, lines: LINES_PER_ORDER },
      options,
    );
    if (!Array.isArray(data.nodes)) {
      throw new ShopifyResponseError("Purchase orders by ID: no nodes");
    }
    for (const node of data.nodes) {
      // A deleted order comes back as null; an ID of another type as an empty object.
      if (!node || !("lineItems" in node)) continue;
      orders.push(await withAllLines(graphql, node, options));
    }
  }
  return orders;
}

/** A purchase order without its lines: enough to choose which orders to look at. */
export type PurchaseOrderSummary = Omit<PurchaseOrder, "lines">;

const SUMMARIES_PER_PAGE = 250;
// 5,000 orders, as for the supplier names.
const SUMMARIES_MAX_PAGES = 20;

const PURCHASE_ORDER_SUMMARIES = `#graphql
  query PurchaseOrderSummaries($first: Int!, $after: String) {
    inventoryPurchaseOrders(first: $first, after: $after) {
      nodes {
        id
        name
        status
        currency
        dateCreated
        orderedAt
        origin {
          supplierName
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

/**
 * Every purchase order without its lines: a query per 250 orders, against one per 20 for
 * `listPurchaseOrders`. Stops with a ShopifyLimitError past 5,000 orders.
 */
export async function listPurchaseOrderSummaries(
  graphql: AdminGraphql,
  options: RunOptions = {},
): Promise<PurchaseOrderSummary[]> {
  const nodes = await fetchAll(
    "Purchase order summaries",
    async (after) => {
      const data = await runQuery<PurchaseOrderSummariesQuery>(
        graphql,
        PURCHASE_ORDER_SUMMARIES,
        { first: SUMMARIES_PER_PAGE, after },
        options,
      );
      return data.inventoryPurchaseOrders;
    },
    { maxPages: SUMMARIES_MAX_PAGES },
  );
  return nodes.map(toSummary);
}

const SUPPLIER_NAMES_PER_PAGE = 250;
// 5,000 orders. Past that the read stops with a ShopifyLimitError instead of spending the
// store's API budget on a list of names.
const SUPPLIER_NAMES_MAX_PAGES = 20;

const PURCHASE_ORDER_SUPPLIERS = `#graphql
  query PurchaseOrderSuppliers($first: Int!, $after: String) {
    inventoryPurchaseOrders(first: $first, after: $after) {
      nodes {
        origin {
          supplierName
        }
      }
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

/**
 * The supplier name of every purchase order that has one, one entry per order (so a name
 * repeats as often as it was ordered from). Much cheaper than `listPurchaseOrders` when only
 * the names are needed.
 */
export async function listPurchaseOrderSupplierNames(
  graphql: AdminGraphql,
  options: RunOptions = {},
): Promise<string[]> {
  const nodes = await fetchAll(
    "Purchase order suppliers",
    async (after) => {
      const data = await runQuery<PurchaseOrderSuppliersQuery>(
        graphql,
        PURCHASE_ORDER_SUPPLIERS,
        { first: SUPPLIER_NAMES_PER_PAGE, after },
        options,
      );
      return data.inventoryPurchaseOrders;
    },
    { maxPages: SUPPLIER_NAMES_MAX_PAGES },
  );
  return nodes.flatMap((node) => {
    const value: unknown = node.origin?.supplierName;
    const name = typeof value === "string" ? value.trim() : "";
    return name.length > 0 ? [name] : [];
  });
}
