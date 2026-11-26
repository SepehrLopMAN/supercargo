import db from "./db.server";
import { invoiceFiles } from "./invoice-files.server";
import {
  handleShopWebhook,
  parseTriggeredAt,
  webhookLogLine,
} from "./lib/webhooks";
import { authenticate } from "./shopify.server";

/**
 * Shared action for the lifecycle and compliance webhook routes.
 *
 * `authenticate.webhook` verifies the HMAC signature and answers 401 itself when it is invalid,
 * so nothing below runs for an unsigned or tampered request. What the webhook does to stored
 * data is decided in `app/lib/webhooks.ts`.
 */
export async function shopWebhookAction(request: Request): Promise<Response> {
  const triggeredAt = parseTriggeredAt(
    request.headers.get("X-Shopify-Triggered-At"),
  );
  const { topic, shop, webhookId } = await authenticate.webhook(request);
  const outcome = await handleShopWebhook(
    { db, files: invoiceFiles },
    topic,
    shop,
    { triggeredAt },
  );
  console.log(webhookLogLine(topic, shop, webhookId, outcome));
  return new Response();
}
