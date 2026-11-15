// Turns a Shopify API failure into a reason a page can explain to the merchant.

import {
  ShopifyAccessError,
  ShopifyGraphqlError,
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

/**
 * Receives each Shopify failure that a page turns into a message for the merchant, with what
 * was being read. The route passes one that writes to the server log.
 */
export type ReportLoadFailure = (what: string, error: ShopifyApiError) => void;

const MAX_MESSAGE_LENGTH = 500;

/**
 * One log line for a failed Shopify read: what was being read, the error type, its message and
 * any GraphQL error codes. Built from the error's own text only, never from a response body.
 */
export function loadFailureLine(what: string, error: ShopifyApiError): string {
  const message = error.message.replace(/\s+/g, " ").trim();
  const shown =
    message.length > MAX_MESSAGE_LENGTH
      ? `${message.slice(0, MAX_MESSAGE_LENGTH)}...`
      : message;
  const codes =
    error instanceof ShopifyGraphqlError && error.codes.length > 0
      ? ` (codes: ${error.codes.join(", ")})`
      : "";
  return `[shopify] could not read ${what}: ${error.name}: ${shown}${codes}`;
}
