// Turns a Shopify API failure into a reason a page can explain to the merchant.

import {
  ShopifyAccessError,
  ShopifyApiError,
  ShopifyGraphqlError,
  ShopifyLimitError,
  ShopifyThrottledError,
} from "./shopify/client.ts";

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

/** What one read from Shopify gave: its value, or why there is none. */
export type ShopifyRead<T> =
  { ok: true; value: T } | { ok: false; problem: LoadProblem };

/**
 * Runs one read from Shopify for a page that can show part of its data. A Shopify API failure
 * is reported and becomes a value; anything else (a bug, an auth restart) is rethrown.
 */
export async function readFromShopify<T>(
  what: string,
  read: () => Promise<T>,
  reportFailure?: ReportLoadFailure,
): Promise<ShopifyRead<T>> {
  try {
    return { ok: true, value: await read() };
  } catch (error) {
    if (!(error instanceof ShopifyApiError)) throw error;
    reportFailure?.(what, error);
    return { ok: false, problem: problemOf(error) };
  }
}
