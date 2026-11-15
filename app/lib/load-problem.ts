// Turns a Shopify API failure into a reason a page can explain to the merchant.

import {
  ShopifyAccessError,
  ShopifyLimitError,
  ShopifyThrottledError,
} from "./shopify/client.ts";
import type { ShopifyApiError } from "./shopify/client.ts";

/** Why data could not be loaded from Shopify. */
export type LoadProblem = "access" | "throttled" | "limit" | "shopify";

export function problemOf(error: ShopifyApiError): LoadProblem {
  if (error instanceof ShopifyAccessError) return "access";
  if (error instanceof ShopifyThrottledError) return "throttled";
  if (error instanceof ShopifyLimitError) return "limit";
  return "shopify";
}
