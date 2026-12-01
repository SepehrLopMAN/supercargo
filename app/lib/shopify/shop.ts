// The store itself: its name, because Shopify writes that name into the vendor field of a
// product saved without one, so it turns up among the supplier names; and its currency, the
// currency of every unit cost.

import type { ShopCurrencyQuery, ShopNameQuery } from "../../types/admin.generated.d.ts";
import { ShopifyResponseError, runQuery } from "./client.ts";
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

const SHOP_CURRENCY = `#graphql
  query ShopCurrency {
    shop {
      currencyCode
    }
  }
`;

/** The store's currency (ISO code), which unit costs are kept in. */
export async function getShopCurrency(
  graphql: AdminGraphql,
  options: RunOptions = {},
): Promise<string> {
  const data = await runQuery<Partial<ShopCurrencyQuery>>(
    graphql,
    SHOP_CURRENCY,
    {},
    options,
  );
  const code: unknown = data.shop?.currencyCode;
  if (typeof code !== "string" || !/^[A-Z]{3}$/.test(code)) {
    throw new ShopifyResponseError("Shopify returned no store currency");
  }
  return code;
}
