// Product vendors: the free-text "Vendor" field on products. Shopify has no supplier object
// that products point at, so this list is one of the two places supplier names come from (the
// other is the supplier name on purchase orders).

import type { ProductVendorsQuery } from "../../types/admin.generated.d.ts";
import { fetchAll, runQuery } from "./client.ts";
import type { AdminGraphql, RunOptions } from "./client.ts";

const VENDORS_PER_PAGE = 250;

const PRODUCT_VENDORS = `#graphql
  query ProductVendors($first: Int!, $after: String) {
    productVendors(first: $first, after: $after) {
      nodes
      pageInfo {
        hasNextPage
        endCursor
      }
    }
  }
`;

const EMPTY = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };

/** Every distinct vendor name used on the store's products. Blank vendors are left out. */
export async function listProductVendors(
  graphql: AdminGraphql,
  options: RunOptions = {},
): Promise<string[]> {
  const names = await fetchAll<string>("Product vendors", async (after) => {
    const data = await runQuery<ProductVendorsQuery>(
      graphql,
      PRODUCT_VENDORS,
      { first: VENDORS_PER_PAGE, after },
      options,
    );
    // The field is nullable; a store without products has nothing to list.
    return data.productVendors ?? EMPTY;
  });
  return names.filter(
    (name) => typeof name === "string" && name.trim().length > 0,
  );
}
