import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { loadHomePage } from "../lib/home";
import type { HomePage } from "../lib/home";
import type { LoadProblem } from "../lib/load-problem";
import { receivedSummary } from "../lib/purchase-orders-page";
import {
  getPurchaseOrders,
  listPurchaseOrderSummaries,
} from "../lib/shopify/purchase-orders";
import { listShipmentsForPurchaseOrder } from "../lib/shopify/shipments";
import { ORDER_STATUS } from "../order-labels";
import { authenticateShop, logLoadFailure } from "../shop.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { data: shopData, graphql } = await authenticateShop(request);
  return loadHomePage({
    listSuppliers: () => shopData.suppliers.list(),
    listWaitingInvoices: (limit) => shopData.invoices.listWaiting(limit),
    // Open orders of any age: the list without lines, then a few orders checked per load.
    orders: {
      listSummaries: () => listPurchaseOrderSummaries(graphql),
      getOrders: (ids) => getPurchaseOrders(graphql, ids),
      listShipments: (id) => listShipmentsForPurchaseOrder(graphql, id),
      listChecks: () => shopData.orderChecks.list(),
      recordChecks: (checks) => shopData.orderChecks.record(checks),
      forgetChecks: (ids) => shopData.orderChecks.forget(ids),
      reportFailure: logLoadFailure,
    },
  });
};

const PROBLEMS: Record<LoadProblem, string> = {
  access:
    "The app is missing a permission it needs to read purchase orders. Open the app again from your Shopify admin and approve the permissions it asks for.",
  throttled:
    "Shopify limited how fast the app can read your data. Wait a minute, then reload this page.",
  limit:
    "This store has more purchase orders than this page reads, so they were not checked.",
  shopify:
    "Shopify returned an error, so purchase orders were not checked. Reload the page to try again.",
};

function plural(count: number, one: string, many: string): string {
  return count === 1 ? `1 ${one}` : `${count} ${many}`;
}

/** Shown when nothing that was checked needs the merchant. */
function NothingFound({ home }: { home: HomePage }) {
  if (home.ordersUnchecked > 0) {
    // Some orders were not looked at yet, so this must not read as "all clear".
    return (
      <s-section heading="No open purchase orders found so far">
        <s-paragraph>
          Every saved supplier has an email address.{" "}
          {`${plural(home.ordersUnchecked, "placed purchase order has", "placed purchase orders have")} not been checked yet. `}
          A few are checked each time this page opens: reload it to check more.{" "}
          <s-link href="/app/purchase-orders">See all purchase orders</s-link>
        </s-paragraph>
      </s-section>
    );
  }
  return (
    <s-section heading="Nothing needs your attention">
      <s-paragraph>
        Every saved supplier has an email address.{" "}
        {home.ordersChecked === 0
          ? "No purchase order has been placed yet."
          : "No purchase order is waiting for stock."}
      </s-paragraph>
    </s-section>
  );
}

function AddSuppliers() {
  return (
    <s-section heading="Add your suppliers">
      <s-paragraph>
        No suppliers are saved yet. The Suppliers page lists the names found on
        your products and purchase orders, ready to add.
      </s-paragraph>
      <s-link href="/app/suppliers">Go to Suppliers</s-link>
    </s-section>
  );
}

function MissingEmails({ home }: { home: HomePage }) {
  const total = home.suppliersMissingEmailTotal;
  const hidden = total - home.suppliersMissingEmail.length;
  return (
    <s-section
      heading={`${plural(total, "supplier has", "suppliers have")} no email address`}
    >
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Supplier</s-table-header>
          <s-table-header listSlot="inline">Fix</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {home.suppliersMissingEmail.map((supplier) => (
            <s-table-row key={supplier.id}>
              <s-table-cell>{supplier.name}</s-table-cell>
              <s-table-cell>
                <s-link
                  href={`/app/suppliers/${supplier.id}`}
                  accessibilityLabel={`Add an email address for ${supplier.name}`}
                >
                  Add email
                </s-link>
              </s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
      {hidden > 0 ? (
        <s-paragraph>
          {`And ${hidden} more. `}
          <s-link href="/app/suppliers">See all suppliers</s-link>
        </s-paragraph>
      ) : null}
    </s-section>
  );
}

function WaitingInvoices({ home }: { home: HomePage }) {
  const hidden = home.invoicesWaitingTotal - home.invoicesWaiting.length;
  return (
    <s-section
      heading={`${plural(home.invoicesWaitingTotal, "invoice is", "invoices are")} waiting for a check`}
    >
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Invoice</s-table-header>
          <s-table-header listSlot="secondary">Purchase order</s-table-header>
          <s-table-header listSlot="labeled">Uploaded on</s-table-header>
          <s-table-header listSlot="inline">Next step</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {home.invoicesWaiting.map((invoice) => (
            <s-table-row key={invoice.id}>
              <s-table-cell>
                <s-link
                  href={`/app/invoices/${invoice.id}`}
                  accessibilityLabel={`Open the invoice ${invoice.fileName}`}
                >
                  {invoice.fileName}
                </s-link>
              </s-table-cell>
              <s-table-cell>{invoice.purchaseOrderName}</s-table-cell>
              <s-table-cell>{invoice.uploadedOn}</s-table-cell>
              <s-table-cell>{invoice.next}</s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
      {hidden > 0 ? (
        <s-paragraph>
          {`And ${hidden} more. `}
          <s-link href="/app/invoices">See all invoices</s-link>
        </s-paragraph>
      ) : null}
    </s-section>
  );
}

function OpenOrders({ home }: { home: HomePage }) {
  return (
    <s-section
      heading={`${plural(home.openOrders.length, "purchase order is", "purchase orders are")} waiting for stock`}
    >
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Purchase order</s-table-header>
          <s-table-header listSlot="secondary">Supplier</s-table-header>
          <s-table-header listSlot="labeled">Ordered on</s-table-header>
          <s-table-header listSlot="labeled">Arrived</s-table-header>
          <s-table-header listSlot="inline">Status</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {home.openOrders.map((order) => {
            const status = ORDER_STATUS[order.status];
            return (
              <s-table-row key={order.id}>
                <s-table-cell>
                  <s-link
                    href="/app/purchase-orders"
                    accessibilityLabel={`Open purchase orders to see ${order.name}`}
                  >
                    {order.name}
                  </s-link>
                </s-table-cell>
                <s-table-cell>{order.supplierName ?? "—"}</s-table-cell>
                <s-table-cell>{order.date}</s-table-cell>
                <s-table-cell>{receivedSummary(order.totals)}</s-table-cell>
                <s-table-cell>
                  <s-badge tone={status.tone}>{status.label}</s-badge>
                </s-table-cell>
              </s-table-row>
            );
          })}
        </s-table-body>
      </s-table>
    </s-section>
  );
}

/** Says that some orders were not looked at yet, whatever else the page shows. */
function UncheckedOrders({ home }: { home: HomePage }) {
  return (
    <s-section>
      <s-paragraph>
        {`${plural(home.ordersUnchecked, "placed purchase order has", "placed purchase orders have")} not been checked yet, so this list may be incomplete. `}
        A few are checked each time this page opens: reload it to check more.{" "}
        <s-link href="/app/purchase-orders">See all purchase orders</s-link>
      </s-paragraph>
    </s-section>
  );
}

export default function Home() {
  const home = useLoaderData<typeof loader>();

  return (
    <s-page heading="Needs attention">
      {home.ordersProblem ? (
        <s-banner tone="warning" heading="Purchase orders couldn't be checked">
          {PROBLEMS[home.ordersProblem]}
        </s-banner>
      ) : null}

      {home.nothingFound ? <NothingFound home={home} /> : null}
      {home.noSuppliers ? <AddSuppliers /> : null}
      {home.suppliersMissingEmailTotal > 0 ? (
        <MissingEmails home={home} />
      ) : null}
      {home.invoicesWaitingTotal > 0 ? <WaitingInvoices home={home} /> : null}
      {home.openOrders.length > 0 ? <OpenOrders home={home} /> : null}
      {!home.nothingFound && home.ordersUnchecked > 0 ? (
        <UncheckedOrders home={home} />
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
