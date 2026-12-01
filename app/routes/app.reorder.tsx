import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import { data, Form, useActionData, useNavigation } from "react-router";
import { useState } from "react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { problemOf } from "../lib/load-problem";
import type { LoadProblem } from "../lib/load-problem";
import {
  loadReorderPage,
  MAX_REORDER_REQUEST_BYTES,
  readReorderForm,
} from "../lib/reorder-load";
import {
  DEFAULT_COVER_DAYS,
  DEFAULT_LEAD_TIME_DAYS,
  MAX_QUANTITY,
  parseQuantity,
  purchaseOrderCsv,
  QUANTITY_ERROR,
} from "../lib/reorder-page";
import type { ReorderGroup } from "../lib/reorder-page";
import { ShopifyApiError } from "../lib/shopify/client";
import { getInventoryItems } from "../lib/shopify/inventory";
import { listPurchaseOrders } from "../lib/shopify/purchase-orders";
import { listShipmentsForPurchaseOrder } from "../lib/shopify/shipments";
import { PayloadTooLargeError, readFormDataWithLimit } from "../lib/upload";
import { listVariantsByVendor } from "../lib/shopify/variants";
import { listProductVendors } from "../lib/shopify/vendors";
import { authenticateShop, logLoadFailure } from "../shop.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticateShop(request);
  return null;
};

const PROBLEM_TEXT: Record<LoadProblem, string> = {
  access: "The app can't read this from Shopify. Check the app's permissions.",
  throttled: "Shopify is busy. Wait a minute and try again.",
  limit: "The store has more data than the app can read at once.",
  shopify: "Shopify couldn't be reached. Try again.",
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { data: shopData, graphql } = await authenticateShop(request);
  let body: FormData;
  try {
    body = await readFormDataWithLimit(request, MAX_REORDER_REQUEST_BYTES);
  } catch (error) {
    if (!(error instanceof PayloadTooLargeError)) throw error;
    return data(
      { ok: false as const, error: "The sales file is larger than 5 MB" },
      { status: 413 },
    );
  }
  const form = await readReorderForm(body, DEFAULT_LEAD_TIME_DAYS);
  if (!form.ok) return data({ ok: false as const, error: form.error }, { status: 400 });
  try {
    const result = await loadReorderPage(
      {
        listSupplierLinks: () => shopData.supplierItems.listAll(),
        listVendorItemIds: async () =>
          (await listVariantsByVendor(graphql, await listProductVendors(graphql))).map(
            (item) => item.inventoryItemId,
          ),
        getInventoryItems: (ids) => getInventoryItems(graphql, ids),
        listPurchaseOrders: () => listPurchaseOrders(graphql),
        listShipments: (id) => listShipmentsForPurchaseOrder(graphql, id),
      },
      form.form,
    );
    if (!result.ok) return data({ ok: false as const, error: result.error }, { status: 400 });
    return { ...result, options: form.form.options };
  } catch (error) {
    if (!(error instanceof ShopifyApiError)) throw error;
    logLoadFailure("Reorder page", error);
    return data(
      { ok: false as const, error: PROBLEM_TEXT[problemOf(error)] },
      { status: 502 },
    );
  }
};

function downloadCsv(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function fileName(group: ReorderGroup): string {
  const slug = group.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `reorder-${slug || "supplier"}-${new Date().toISOString().slice(0, 10)}.csv`;
}

function Group({ group, currency }: { group: ReorderGroup; currency: string | null }) {
  const [quantities, setQuantities] = useState<Map<string, number>>(new Map());
  const [invalid, setInvalid] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  function change(id: string, value: string) {
    const quantity = parseQuantity(value);
    const nextInvalid = new Set(invalid);
    const next = new Map(quantities);
    next.delete(id);
    if (quantity === "invalid") {
      nextInvalid.add(id);
    } else {
      nextInvalid.delete(id);
      if (quantity !== null) next.set(id, quantity);
    }
    setInvalid(nextInvalid);
    setQuantities(next);
    setError(nextInvalid.size > 0 ? QUANTITY_ERROR : null);
  }

  function exportGroup() {
    if (invalid.size > 0) {
      setError(`${QUANTITY_ERROR}. Correct it before downloading.`);
      return;
    }
    const csv = purchaseOrderCsv(group, quantities);
    if (csv === null) {
      setError("Every quantity is 0: nothing to download.");
      return;
    }
    downloadCsv(fileName(group), csv);
  }

  const heading =
    group.kind === "vendor" ? `${group.name} (product vendor, not a saved supplier)` : group.name;
  return (
    <s-section heading={heading}>
      <s-stack gap="base">
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Item</s-table-header>
            <s-table-header listSlot="secondary">SKU</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">Available</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">On order</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">Sold a day</s-table-header>
            <s-table-header listSlot="labeled" format="numeric">Lead time</s-table-header>
            <s-table-header listSlot="labeled">Quantity</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {group.lines.map((line) => (
              <s-table-row key={line.inventoryItemId}>
                <s-table-cell>
                  <s-stack gap="small-100">
                    <s-text>{line.title}</s-text>
                    <s-text color="subdued">{line.why}</s-text>
                  </s-stack>
                </s-table-cell>
                <s-table-cell>{line.sku ?? "–"}</s-table-cell>
                <s-table-cell>
                  {line.incoming > 0
                    ? `${line.available} (+${line.incoming} in transit)`
                    : String(line.available)}
                </s-table-cell>
                <s-table-cell>
                  {line.onOrderFrom ? `${line.onOrder} (${line.onOrderFrom})` : "0"}
                </s-table-cell>
                <s-table-cell>{line.dailySales}</s-table-cell>
                <s-table-cell>{`${line.leadTimeDays} days (${line.leadTimeFrom})`}</s-table-cell>
                <s-table-cell>
                  <s-number-field
                    label={`Quantity of ${line.title}`}
                    labelAccessibilityVisibility="exclusive"
                    min={0}
                    max={MAX_QUANTITY}
                    step={line.packSize}
                    placeholder={String(line.suggested)}
                    details={line.packSize > 1 ? `Packs of ${line.packSize}` : undefined}
                    onInput={(event) => change(line.inventoryItemId, event.currentTarget.value)}
                  />
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        {error ? <s-text tone="critical">{error}</s-text> : null}
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-button onClick={exportGroup}>Download purchase order (CSV)</s-button>
          <s-text color="subdued">
            {`${group.totalUnits} units suggested${currency ? `; costs are in ${currency}` : ""}. An empty quantity uses the suggestion.`}
          </s-text>
        </s-stack>
      </s-stack>
    </s-section>
  );
}

export default function Reorder() {
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const loading = navigation.state === "submitting";
  return (
    <s-page heading="Reorder">
      <s-section heading="Sales file">
        <Form method="post" encType="multipart/form-data">
          <s-stack gap="base">
            <s-paragraph>
              Upload a CSV of units sold per SKU, for example your sales report by product variant
              exported from Shopify Analytics. It needs a SKU column and a units sold column. The
              file is read for this page only and is not stored.
            </s-paragraph>
            <input type="file" name="sales" accept=".csv,text/csv" aria-label="Sales file" />
            <s-stack direction="inline" gap="base">
              <s-number-field
                label="Days the file covers"
                name="windowDays"
                defaultValue={String(result?.ok ? result.options.windowDays : 30)}
                min={1}
                max={365}
              />
              <s-number-field
                label="Days of stock to cover after delivery"
                name="coverDays"
                defaultValue={String(result?.ok ? result.options.coverDays : DEFAULT_COVER_DAYS)}
                min={0}
                max={365}
              />
            </s-stack>
            <s-paragraph>
              {`Lead time comes from the item's supplier settings, else the supplier's, else ${DEFAULT_LEAD_TIME_DAYS} days.`}
            </s-paragraph>
            <s-button type="submit" variant="primary" loading={loading}>
              Suggest quantities
            </s-button>
          </s-stack>
        </Form>
      </s-section>

      {result && !result.ok ? <s-banner tone="critical">{result.error}</s-banner> : null}

      {result?.ok ? (
        <>
          <s-banner tone={result.sales.skipped > 0 || result.sales.truncated ? "warning" : "info"}>
            {`Read ${result.sales.rows} sales rows` +
              (result.sales.skipped > 0
                ? `; ${result.sales.skipped} rows without a SKU or a whole number were left out`
                : "") +
              (result.sales.truncated ? "; the file was longer than the app reads, so the end was left out" : "") +
              `. ${result.page.enough} items have enough stock; ${result.page.noSales} items have no sales in the file.`}
          </s-banner>
          {result.page.groups.length === 0 ? (
            <s-section>
              <s-paragraph>Nothing needs ordering for the days chosen.</s-paragraph>
            </s-section>
          ) : (
            result.page.groups.map((group) => (
              <Group key={group.key} group={group} currency={result.currency} />
            ))
          )}
        </>
      ) : null}
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
