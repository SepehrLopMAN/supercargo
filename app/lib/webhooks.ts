// What each lifecycle and compliance webhook does to stored data.
//
// The routes verify the request (HMAC) and call `handleShopWebhook`; the decisions live here so
// they can be tested against a real database. Every branch is safe to repeat, because Shopify
// retries webhooks and may deliver one more than once.

import type { PrismaClient } from "@prisma/client";
import type { FileStorage } from "./file-storage.ts";
import { deleteShopData, shopInstalledAt } from "./shop-data.ts";

/** Where the app keeps a store's data: its database rows and its uploaded files. */
export interface ShopStores {
  db: PrismaClient;
  files: FileStorage;
}

export type WebhookOutcome =
  /** Uninstall or shop/redact: everything stored for the store was deleted. */
  | {
      action: "shop_data_deleted";
      shopDeleted: boolean;
      sessionsDeleted: number;
    }
  /**
   * Uninstall or shop/redact for a store with nothing stored: never seen, or already deleted
   * by an earlier webhook. Its own name, so the log does not suggest a deletion happened.
   */
  | { action: "nothing_to_delete" }
  /** An uninstall that happened before the store's current install. Nothing was changed. */
  | { action: "stale_uninstall_ignored" }
  /** customers/data_request or customers/redact: the app stores no customer data. */
  | { action: "no_customer_data" }
  /** A topic this handler has no rule for. Nothing was changed. */
  | { action: "ignored" };

/** "shop/redact" and "SHOP_REDACT" are the same topic. */
export function normalizeTopic(topic: string): string {
  return topic.trim().toUpperCase().replace(/[/.]/g, "_");
}

/**
 * Applies a webhook to the store's data.
 *
 * - `app/uninstalled`, `shop/redact`: delete the store's uploaded files (invoices), the Shop
 *   row, every row that belongs to it, and the store's sessions. Shopify sends `shop/redact`
 *   48 hours after an uninstall; by then the uninstall webhook has normally done the work, and
 *   this finds nothing left. An uninstall
 *   webhook older than the store's current install is ignored; `shop/redact` is an erasure
 *   request and is always carried out.
 * - `customers/data_request`, `customers/redact`: nothing to return or erase. The app's tables
 *   hold suppliers, item links, supplier invoices and an audit log of staff actions, and no
 *   customer or order data.
 *   If a table with customer data is ever added, this is where it must be handled.
 */
export async function handleShopWebhook(
  stores: ShopStores,
  topic: string,
  shop: string,
  options: WebhookOptions = {},
): Promise<WebhookOutcome> {
  switch (normalizeTopic(topic)) {
    case "APP_UNINSTALLED": {
      // Webhooks can be delayed or retried for hours. If the store has reinstalled since this
      // uninstall was triggered, deleting now would wipe the new install's sessions and data.
      const triggeredAt = options.triggeredAt;
      if (triggeredAt && (await installedAfter(stores.db, shop, triggeredAt))) {
        return { action: "stale_uninstall_ignored" };
      }
      return deleteAll(stores, shop);
    }
    case "SHOP_REDACT":
      return deleteAll(stores, shop);
    case "CUSTOMERS_DATA_REQUEST":
    case "CUSTOMERS_REDACT":
      return { action: "no_customer_data" };
    default:
      return { action: "ignored" };
  }
}

export interface WebhookOptions {
  /** When Shopify triggered the webhook (the `X-Shopify-Triggered-At` header). */
  triggeredAt?: Date | null;
}

/** Parses the `X-Shopify-Triggered-At` header. Returns null when it is missing or malformed. */
export function parseTriggeredAt(header: string | null): Date | null {
  if (!header) return null;
  const date = new Date(header);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function deleteAll(
  stores: ShopStores,
  shop: string,
): Promise<WebhookOutcome> {
  const deleted = await deleteShopData(stores.db, stores.files, shop);
  if (!deleted.shopDeleted && deleted.sessionsDeleted === 0) {
    return { action: "nothing_to_delete" };
  }
  return { action: "shop_data_deleted", ...deleted };
}

async function installedAfter(
  db: PrismaClient,
  shop: string,
  moment: Date,
): Promise<boolean> {
  const installedAt = await shopInstalledAt(db, shop);
  return installedAt !== null && installedAt.getTime() > moment.getTime();
}

/**
 * One log line per webhook. Deliberately leaves out the payload: compliance payloads carry
 * customer ids, emails and phone numbers, which must not end up in logs.
 */
export function webhookLogLine(
  topic: string,
  shop: string,
  webhookId: string,
  outcome: WebhookOutcome,
): string {
  return JSON.stringify({
    event: "webhook",
    topic: normalizeTopic(topic),
    shop,
    webhookId,
    ...outcome,
  });
}
