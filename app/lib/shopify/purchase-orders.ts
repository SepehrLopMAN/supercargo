// Purchase orders (Shopify's native inventory purchase orders). Read-only: the API has no
// mutations for them.
//
// Note: a purchase order's status is only DRAFT or ORDERED. Whether it has been received is
// not on the order; it is derived from shipments (see shipments.ts).

import type {
  PurchaseOrderLinesQuery,
  PurchaseOrderSuppliersQuery,
  PurchaseOrdersQuery,
} from "../../types/admin.generated.d.ts";
import {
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

/**
 * Every purchase order with all of its lines, in Shopify's default order. Orders with more
 * lines than fit in the list query get their remaining lines from follow-up queries.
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
    orders.push({
      id: node.id,
      name: node.name,
      status: node.status,
      currency: node.currency,
      supplierName: node.origin?.supplierName ?? null,
      createdAt: node.dateCreated,
      orderedAt: node.orderedAt ?? null,
      lines: lineNodes.map(toLine),
    });
  }
  return orders;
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
