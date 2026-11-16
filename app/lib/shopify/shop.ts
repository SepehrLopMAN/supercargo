// The store itself. Only its name is read, because Shopify writes that name into the vendor
// field of a product saved without one, so it turns up among the supplier names.

import type { ShopNameQuery } from "../../types/admin.generated.d.ts";
import { runQuery } from "./client.ts";
import type { AdminGraphql, RunOptions } from "./client.ts";

const SHOP_NAME = `#graphql
  query ShopName {
    shop {
      name
    }
  }
`;

/** The store's name as set in its settings, trimmed. Null when Shopify sends none. */
export async function getShopName(
  graphql: AdminGraphql,
  options: RunOptions = {},
): Promise<string | null> {
  const data = await runQuery<Partial<ShopNameQuery>>(
    graphql,
    SHOP_NAME,
    {},
    options,
  );
  const name: unknown = data.shop?.name;
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : null;
}
