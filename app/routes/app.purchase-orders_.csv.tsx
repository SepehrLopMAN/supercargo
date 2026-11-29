import type { LoaderFunctionArgs } from "react-router";
import { csvFileName, csvResponse } from "../lib/csv";
import { MAX_CSV_ORDERS, loadPurchaseOrdersCsv } from "../lib/list-csv";
import type { LoadProblem } from "../lib/load-problem";
import {
  getPurchaseOrders,
  listPurchaseOrderSummaries,
} from "../lib/shopify/purchase-orders";
import { listShipmentsForPurchaseOrder } from "../lib/shopify/shipments";
import { authenticateShop, logLoadFailure } from "../shop.server";

const PROBLEMS: Record<LoadProblem, { status: number; text: string }> = {
  access: {
    status: 403,
    text: "The app is missing a permission it needs to read purchase orders. Open the app again from your Shopify admin and approve the permissions it asks for.",
  },
  throttled: {
    status: 503,
    text: "Shopify limited how fast the app can read your data. Wait a minute, then try again.",
  },
  limit: {
    status: 413,
    text: `The download covers up to ${MAX_CSV_ORDERS} purchase orders, and this store has more. Nothing was downloaded.`,
  },
  shopify: {
    status: 502,
    text: "Shopify returned an error while the purchase orders were read. Try again.",
  },
};

// The purchase orders page as CSV: every order, one row per line, with what has arrived.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { graphql } = await authenticateShop(request);
  const result = await loadPurchaseOrdersCsv({
    listSummaries: () => listPurchaseOrderSummaries(graphql),
    getOrders: (ids) => getPurchaseOrders(graphql, ids),
    listShipments: (id) => listShipmentsForPurchaseOrder(graphql, id),
    reportFailure: logLoadFailure,
  });
  if (!result.ok) {
    const problem = PROBLEMS[result.problem];
    return new Response(problem.text, {
      status: problem.status,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return csvResponse(result.csv, csvFileName("purchase-orders", new Date()));
};
