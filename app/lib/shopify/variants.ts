// Product variants by vendor: which stock items carry a given vendor name.

import type { VariantsByVendorQuery } from "../../types/admin.generated.d.ts";
import { chunk, fetchAll, runQuery, toVariantTitle } from "./client.ts";
import type { AdminGraphql, RunOptions } from "./client.ts";
import type { StockItem } from "./inventory.ts";

const VARIANTS_PER_PAGE = 100;
// 2,000 variants for one group of vendor names. A read that needs more stops with a limit error.
const MAX_PAGES = 20;
// Keeps the search string short when a supplier has many spellings.
const VENDORS_PER_SEARCH = 10;

const VARIANTS_BY_VENDOR = `#graphql
  query VariantsByVendor($first: Int!, $after: String, $query: String!) {
    productVariants(first: $first, after: $after, query: $query) {
      nodes {
        title
        product {
          title
          vendor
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
`;

type VariantNode = VariantsByVendorQuery["productVariants"]["nodes"][number];

/** `vendor:"Acme \"Best\" Co"`: one search term, with quotes and backslashes escaped. */
export function vendorSearchTerm(vendor: string): string {
  return `vendor:"${vendor.replace(/[\\"]/g, "\\$&")}"`;
}

function toStockItem(node: VariantNode): StockItem {
  return {
    inventoryItemId: node.inventoryItem.id,
    productTitle: node.product.title,
    variantTitle: toVariantTitle(node.title),
    sku: node.inventoryItem.sku?.trim() || null,
    vendor: node.product.vendor,
  };
}

/**
 * The variants of every product whose vendor is one of `vendors`, each once.
 *
 * Shopify's search decides what "is one of" means and may match more loosely than an exact
 * comparison. Each result carries its product's vendor so the caller can apply its own rule.
 */
export async function listVariantsByVendor(
  graphql: AdminGraphql,
  vendors: readonly string[],
  options: RunOptions = {},
): Promise<StockItem[]> {
  const names = [
    ...new Set(
      vendors.map((vendor) => vendor.trim()).filter((vendor) => vendor !== ""),
    ),
  ];
  const items = new Map<string, StockItem>();
  for (const group of chunk(names, VENDORS_PER_SEARCH)) {
    const query = group.map(vendorSearchTerm).join(" OR ");
    const nodes = await fetchAll<VariantNode>(
      "Variants by vendor",
      async (after) => {
        const data = await runQuery<VariantsByVendorQuery>(
          graphql,
          VARIANTS_BY_VENDOR,
          { first: VARIANTS_PER_PAGE, after, query },
          options,
        );
        return data.productVariants;
      },
      { maxPages: MAX_PAGES },
    );
    for (const node of nodes) {
      const item = toStockItem(node);
      if (!items.has(item.inventoryItemId)) {
        items.set(item.inventoryItemId, item);
      }
    }
  }
  return [...items.values()];
}
