import prisma from "./db.server";
import { invoiceFiles, startInvoiceRetention } from "./invoice-files.server";
import { loadFailureLine } from "./lib/load-problem";
import type { ReportLoadFailure } from "./lib/load-problem";
import { ensureShop, shopData } from "./lib/shop-data";
import type { AdminGraphql } from "./lib/shopify/client";
import { authenticate } from "./shopify.server";

/**
 * Authenticates an admin request and returns, next to Shopify's own context, the store's Shop
 * row and the data access object scoped to it. Routes under /app use this instead of calling
 * `authenticate.admin` directly, so every route gets its data through the shop scope.
 *
 * The Shop row is created here on the first authenticated request. Sibling loaders run in
 * parallel, so each one calls this rather than relying on a parent route to have done it.
 */
export async function authenticateShop(request: Request) {
  const context = await authenticate.admin(request);
  const shop = await ensureShop(prisma, context.session.shop);
  startInvoiceRetention();
  const data = shopData(
    prisma,
    { shopId: shop.id, actor: `user:${context.sessionToken.sub}` },
    { files: invoiceFiles },
  );
  // The typed entry point for the modules in app/lib/shopify/.
  const graphql: AdminGraphql = (query, options) =>
    context.admin.graphql(query, options);
  return { ...context, shop, data, graphql };
}

/**
 * Writes the cause of a failed Shopify read to the server log. Pages show the merchant a plain
 * message, so without this line the log would not say which read failed or why.
 */
export const logLoadFailure: ReportLoadFailure = (what, error) => {
  console.error(loadFailureLine(what, error));
};
