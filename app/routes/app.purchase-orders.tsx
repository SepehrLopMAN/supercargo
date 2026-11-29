import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import {
  loadPurchaseOrdersPage,
  parsePage,
  receivedSummary,
} from "../lib/purchase-orders-page";
import type {
  LoadProblem,
  PurchaseOrderLineRow,
  PurchaseOrderRow,
} from "../lib/purchase-orders-page";
import { checksFromRows } from "../lib/open-orders";
import {
  getPurchaseOrders,
  listPurchaseOrderSummaries,
} from "../lib/shopify/purchase-orders";
import { listShipmentsForPurchaseOrder } from "../lib/shopify/shipments";
import { ORDER_STATUS } from "../order-labels";
import type { Tone } from "../order-labels";
import { authenticateShop, logLoadFailure } from "../shop.server";
import { CsvDownload } from "../components/csv-download";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { data: shopData, graphql } = await authenticateShop(request);
  const page = parsePage(new URL(request.url).searchParams.get("page"));
  return loadPurchaseOrdersPage(
    {
      listSummaries: () => listPurchaseOrderSummaries(graphql),
      getOrders: (ids) => getPurchaseOrders(graphql, ids),
      listShipments: (id) => listShipmentsForPurchaseOrder(graphql, id),
      // The home page reuses what this page found out.
      recordRows: (rows) => shopData.orderChecks.record(checksFromRows(rows)),
      reportFailure: logLoadFailure,
    },
    page,
  );
};

const LINE_STATUS: Record<
  PurchaseOrderLineRow["status"],
  { label: string; tone: Tone }
> = {
  none: { label: "Waiting", tone: "neutral" },
  in_transit: { label: "In transit", tone: "info" },
  partial: { label: "Partial", tone: "warning" },
  received: { label: "Received", tone: "success" },
};

const PROBLEMS: Record<LoadProblem, { heading: string; text: string }> = {
  access: {
    heading: "Supercargo can't read purchase orders in this store",
    text: "The app is missing a permission it needs. Open the app again from your Shopify admin and approve the permissions it asks for.",
  },
  throttled: {
    heading: "Shopify is busy right now",
    text: "Shopify limited how fast the app can read your data. Wait a minute, then reload this page.",
  },
  limit: {
    heading: "This store has more data than this page can show",
    text: "Nothing was changed. Loading stopped rather than show an incomplete list.",
  },
  shopify: {
    heading: "Purchase orders couldn't be loaded",
    text: "Shopify returned an error. Nothing was changed. Reload the page to try again.",
  },
};

function LineStatus({ line }: { line: PurchaseOrderLineRow }) {
  if (!line.matchable) {
    return <s-badge tone="neutral">Product deleted</s-badge>;
  }
  const status = LINE_STATUS[line.status];
  return (
    <s-stack direction="inline" gap="small-200">
      <s-badge tone={status.tone}>{status.label}</s-badge>
      {line.overReceived > 0 ? (
        <s-badge tone="warning">{`${line.overReceived} extra`}</s-badge>
      ) : null}
    </s-stack>
  );
}

function OrderSection({ order }: { order: PurchaseOrderRow }) {
  const status = ORDER_STATUS[order.status];
  const heading = order.supplierName
    ? `${order.name} · ${order.supplierName}`
    : order.name;
  const { totals } = order;

  return (
    <s-section heading={heading}>
      <s-stack direction="inline" gap="small">
        <s-badge tone={status.tone}>{status.label}</s-badge>
        <s-text color="subdued">
          {order.status === "draft" ? "Created" : "Ordered"} {order.date}
        </s-text>
        {order.status !== "draft" ? (
          <s-text color="subdued">{receivedSummary(totals)}</s-text>
        ) : null}
      </s-stack>

      {order.unexpectedItems > 0 ? (
        <s-banner tone="warning">
          {order.unexpectedItems === 1
            ? "1 item arrived on this order's shipments that is not on the order."
            : `${order.unexpectedItems} items arrived on this order's shipments that are not on the order.`}
        </s-banner>
      ) : null}

      {order.lines.length === 0 ? (
        <s-paragraph>This purchase order has no items.</s-paragraph>
      ) : (
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Item</s-table-header>
            <s-table-header listSlot="secondary">Supplier SKU</s-table-header>
            <s-table-header listSlot="labeled">Unit cost</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">
              Ordered
            </s-table-header>
            <s-table-header listSlot="labeled" format="numeric">
              Accepted
            </s-table-header>
            <s-table-header listSlot="labeled" format="numeric">
              Rejected
            </s-table-header>
            <s-table-header listSlot="labeled" format="numeric">
              In transit
            </s-table-header>
            <s-table-header listSlot="labeled" format="numeric">
              Not shipped
            </s-table-header>
            <s-table-header listSlot="inline">Status</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {order.lines.map((line) => (
              <s-table-row key={line.id}>
                <s-table-cell>{line.title}</s-table-cell>
                <s-table-cell>{line.supplierSku ?? "—"}</s-table-cell>
                <s-table-cell>{line.unitCost ?? "—"}</s-table-cell>
                <s-table-cell>{line.ordered}</s-table-cell>
                <s-table-cell>{line.accepted}</s-table-cell>
                <s-table-cell>{line.rejected}</s-table-cell>
                <s-table-cell>{line.inTransit}</s-table-cell>
                <s-table-cell>{line.notShipped}</s-table-cell>
                <s-table-cell>
                  <LineStatus line={line} />
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      )}
    </s-section>
  );
}

export default function PurchaseOrders() {
  const data = useLoaderData<typeof loader>();

  if (!data.ok) {
    const problem = PROBLEMS[data.problem];
    return (
      <s-page heading="Purchase orders">
        <s-banner tone="critical" heading={problem.heading}>
          {problem.text}
        </s-banner>
      </s-page>
    );
  }

  if (data.totalOrders === 0) {
    return (
      <s-page heading="Purchase orders">
        <s-section heading="No purchase orders yet">
          <s-paragraph>
            Create a purchase order in your Shopify admin under Products →
            Purchase orders. It will appear here with what was ordered and what
            has been received so far.
          </s-paragraph>
        </s-section>
      </s-page>
    );
  }

  return (
    <s-page heading="Purchase orders">
      <s-section>
        <s-paragraph>
          What you ordered and what has arrived, read from your Shopify purchase
          orders and their shipments. Shopify keeps a received order marked as
          Ordered, so the status here is worked out from the shipments.
        </s-paragraph>
        <CsvDownload
          href="/app/purchase-orders/csv"
          label="Download all purchase orders (CSV)"
        />
      </s-section>

      {data.orders.map((order) => (
        <OrderSection key={order.id} order={order} />
      ))}

      {data.pageCount > 1 ? (
        <s-section>
          <s-stack direction="inline" gap="base">
            {data.page > 1 ? (
              <s-link href={`/app/purchase-orders?page=${data.page - 1}`}>
                Newer
              </s-link>
            ) : null}
            <s-text color="subdued">
              {`Page ${data.page} of ${data.pageCount} · ${data.totalOrders} purchase orders`}
            </s-text>
            {data.page < data.pageCount ? (
              <s-link href={`/app/purchase-orders?page=${data.page + 1}`}>
                Older
              </s-link>
            ) : null}
          </s-stack>
        </s-section>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
