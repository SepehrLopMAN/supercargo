import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import {
  Form,
  data,
  isRouteErrorResponse,
  useActionData,
  useLoaderData,
  useRouteError,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { MAX_DAYS, MAX_PACK_SIZE } from "../lib/limits";
import type { LoadProblem } from "../lib/load-problem";
import { parsePage } from "../lib/purchase-orders-page";
import { NotFoundError } from "../lib/shop-data";
import { getInventoryItemNames } from "../lib/shopify/inventory";
import {
  getPurchaseOrders,
  listPurchaseOrderSummaries,
} from "../lib/shopify/purchase-orders";
import { getShopName } from "../lib/shopify/shop";
import { listVariantsByVendor } from "../lib/shopify/variants";
import { listProductVendors } from "../lib/shopify/vendors";
import {
  loadSupplierItemsPage,
  moveSupplierItemFromForm,
  saveSupplierItemsFromForm,
} from "../lib/supplier-items-page";
import type {
  ItemFormErrors,
  ItemFormValues,
  ItemSource,
  LinkedElsewhereRow,
  SupplierItemRow,
} from "../lib/supplier-items-page";
import { authenticateShop, logLoadFailure } from "../shop.server";

function notFound(): Response {
  return new Response("Supplier not found", { status: 404 });
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { data: shopData, graphql } = await authenticateShop(request);
  if (!params.id) throw notFound();
  const page = await loadSupplierItemsPage(
    {
      listSuppliers: () => shopData.suppliers.listWithAliases(),
      listVendors: () => listProductVendors(graphql),
      getShopName: () => getShopName(graphql),
      listOrders: () => listPurchaseOrderSummaries(graphql),
      getOrders: (ids) => getPurchaseOrders(graphql, ids),
      listVariantsByVendor: (vendors) => listVariantsByVendor(graphql, vendors),
      getItemNames: (ids) => getInventoryItemNames(graphql, ids),
      listLinksForSupplier: (id) => shopData.supplierItems.listForSupplier(id),
      listLinksForItems: (ids) => shopData.supplierItems.listForItems(ids),
      reportFailure: logLoadFailure,
    },
    params.id,
    parsePage(new URL(request.url).searchParams.get("page")),
  );
  // Another shop's supplier id is indistinguishable from one that does not exist.
  if (!page) throw notFound();
  return page;
};

// Two forms post here, told apart by `intent`:
//   "save"  the rows of the items form
//   "move"  "Move to this supplier" next to an item saved for another supplier
export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { data: shopData, redirect } = await authenticateShop(request);
  if (!params.id) throw notFound();
  const form = await request.formData();
  try {
    if (form.get("intent") === "move") {
      const moved = await moveSupplierItemFromForm(shopData, params.id, form);
      if (moved.ok) {
        return redirect(
          `/app/suppliers/${encodeURIComponent(params.id)}/items`,
        );
      }
      // Status 200 on purpose: React Router skips reloading the page's data after a 4xx, and
      // a failed move means the page is out of date (the item was removed or moved since).
      return { kind: "move" as const, error: moved.error };
    }
    const result = await saveSupplierItemsFromForm(shopData, params.id, form);
    if (result.ok) return { kind: "saved" as const, saved: result.saved };
    return data(
      {
        kind: "rejected" as const,
        values: result.values,
        errors: result.errors,
        formError: result.formError,
        saved: result.saved,
      },
      // React Router skips reloading the page's data after a 4xx. When some rows were written
      // before one failed, the page has to reload to show them as saved.
      { status: result.saved > 0 ? 200 : 400 },
    );
  } catch (error) {
    if (error instanceof NotFoundError) throw notFound();
    throw error;
  }
};

const SOURCE_LABEL: Record<ItemSource, string> = {
  vendor: "Product vendor",
  purchase_order: "Purchase orders",
};

const PROBLEMS: Record<LoadProblem, string> = {
  access:
    "The app is missing a permission it needs to read products or purchase orders from Shopify. Open the app again from your Shopify admin and approve the permissions it asks for.",
  throttled:
    "Shopify limited how fast the app can read your data. Wait a minute, then reload this page to see every item.",
  limit:
    "This store has more products or purchase orders than this page reads, so some of this supplier's items are not shown.",
  shopify:
    "Shopify returned an error, so some of this supplier's items are not shown. Reload the page to try again.",
};

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function ItemFields({
  row,
  values,
  errors,
}: {
  row: SupplierItemRow;
  values: ItemFormValues;
  errors: ItemFormErrors[string];
}) {
  return (
    <s-stack gap="small-200">
      <input type="hidden" name="item" value={row.key} />
      <s-stack direction="inline" gap="small-200">
        <s-text type="strong">{row.name}</s-text>
        {row.saved ? <s-badge tone="success">Saved</s-badge> : null}
        {row.sources.map((source) => (
          <s-badge key={source} tone="neutral">
            {SOURCE_LABEL[source]}
          </s-badge>
        ))}
      </s-stack>
      {row.sku ? <s-text color="subdued">{`SKU ${row.sku}`}</s-text> : null}
      {errors.row ? <s-banner tone="critical">{errors.row}</s-banner> : null}
      <s-stack direction="inline" gap="base">
        <s-number-field
          label="Pack size"
          name={`packSize:${row.key}`}
          min={1}
          max={MAX_PACK_SIZE}
          step={1}
          inputMode="numeric"
          defaultValue={values.packSize}
          error={errors.packSize}
        />
        <s-text-field
          label="Supplier SKU"
          name={`supplierSku:${row.key}`}
          details={
            row.skuOnOrders
              ? `On purchase orders: ${row.skuOnOrders}`
              : undefined
          }
          defaultValue={values.supplierSku}
          error={errors.supplierSku}
        />
        <s-number-field
          label="Lead time in days"
          name={`leadTimeDays:${row.key}`}
          min={0}
          max={MAX_DAYS}
          step={1}
          inputMode="numeric"
          defaultValue={values.leadTimeDays}
          error={errors.leadTimeDays}
        />
      </s-stack>
    </s-stack>
  );
}

function LinkedElsewhere({
  items,
  total,
  supplierName,
}: {
  items: LinkedElsewhereRow[];
  total: number;
  supplierName: string;
}) {
  if (total === 0) return null;
  return (
    <s-section heading="Saved for another supplier">
      <s-paragraph>
        Shopify also connects these items with {supplierName}, but you saved
        them for another supplier. An item has one supplier here. Moving an item
        keeps its pack size, supplier SKU and lead time.
      </s-paragraph>
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Item</s-table-header>
          <s-table-header listSlot="labeled">Saved for</s-table-header>
          <s-table-header listSlot="inline">Move</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {items.map((item) => (
            <s-table-row key={item.key}>
              <s-table-cell>
                <s-stack gap="small-200">
                  <s-text>{item.name}</s-text>
                  {item.sku ? (
                    <s-text color="subdued">{`SKU ${item.sku}`}</s-text>
                  ) : null}
                </s-stack>
              </s-table-cell>
              <s-table-cell>
                <s-link href={`/app/suppliers/${item.supplier.id}/items`}>
                  {item.supplier.name}
                </s-link>
              </s-table-cell>
              <s-table-cell>
                <Form method="post">
                  <input type="hidden" name="intent" value="move" />
                  <input type="hidden" name="item" value={item.key} />
                  <s-button
                    type="submit"
                    accessibilityLabel={`Move ${item.name} to ${supplierName}`}
                  >
                    Move to this supplier
                  </s-button>
                </Form>
              </s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
      {total > items.length ? (
        <s-paragraph>
          <s-text color="subdued">{`And ${total - items.length} more.`}</s-text>
        </s-paragraph>
      ) : null}
    </s-section>
  );
}

export default function SupplierItems() {
  const page = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const rejected = result?.kind === "rejected" ? result : null;
  const supplierUrl = `/app/suppliers/${page.supplier.id}`;
  const leadTime =
    page.supplier.leadTimeDays === null
      ? "the supplier has none set yet"
      : plural(page.supplier.leadTimeDays, "day", "days");

  return (
    <s-page heading={`${page.supplier.name}: items`}>
      {page.shopifyProblem ? (
        <s-banner tone="warning" heading="Some items couldn't be loaded">
          {PROBLEMS[page.shopifyProblem]}
        </s-banner>
      ) : null}
      {result?.kind === "saved" ? (
        <s-banner tone="success">
          {result.saved === 0
            ? "Nothing had changed."
            : `Saved ${plural(result.saved, "item", "items")}.`}
        </s-banner>
      ) : null}
      {result?.kind === "move" ? (
        <s-banner tone="critical" heading="The item was not moved">
          {result.error}
        </s-banner>
      ) : null}
      {rejected ? (
        <s-banner tone="critical" heading="Not everything was saved">
          {rejected.formError ??
            (rejected.saved === 0
              ? "Correct the fields marked below and save again. Nothing was saved."
              : `${plural(rejected.saved, "item was", "items were")} saved. The items marked below were not.`)}
        </s-banner>
      ) : null}

      <s-section>
        <s-paragraph>
          The items Shopify connects with this supplier: products with its name
          as their vendor, and items on its purchase orders. Set how many units
          come in one pack and the supplier&apos;s own SKU for an item. Leave
          the lead time empty to use the supplier&apos;s ({leadTime}).
        </s-paragraph>
        <s-paragraph>
          An item is saved once it has a pack size above 1, a supplier SKU or a
          lead time.{" "}
          <s-link href={supplierUrl}>Back to {page.supplier.name}</s-link>
        </s-paragraph>
      </s-section>

      {page.totalItems === 0 &&
      page.linkedElsewhereTotal > 0 ? null : page.totalItems === 0 ? (
        <s-section heading="No items found">
          <s-paragraph>
            {page.shopifyProblem
              ? "No items could be read for this supplier."
              : "No product has this supplier's name as its vendor, and none of its purchase orders has items. Check the spellings on the supplier's page, or set the vendor on its products in Shopify."}
          </s-paragraph>
        </s-section>
      ) : (
        <s-section
          heading={`${plural(page.totalItems, "item", "items")}, ${page.savedItems} saved`}
        >
          <Form method="post">
            <input type="hidden" name="intent" value="save" />
            <s-stack gap="large">
              {page.rows.map((row) => (
                <ItemFields
                  key={row.key}
                  row={row}
                  values={rejected?.values[row.key] ?? row.values}
                  errors={rejected?.errors[row.key] ?? {}}
                />
              ))}
              <s-stack direction="inline" gap="base">
                <s-button type="submit" variant="primary">
                  Save
                </s-button>
                {page.pageCount > 1 ? (
                  <s-text color="subdued">
                    Save before you go to another page.
                  </s-text>
                ) : null}
              </s-stack>
            </s-stack>
          </Form>
          {page.pageCount > 1 ? (
            <s-stack direction="inline" gap="base">
              {page.page > 1 ? (
                <s-link href={`${supplierUrl}/items?page=${page.page - 1}`}>
                  Previous
                </s-link>
              ) : null}
              <s-text color="subdued">
                {`Page ${page.page} of ${page.pageCount}`}
              </s-text>
              {page.page < page.pageCount ? (
                <s-link href={`${supplierUrl}/items?page=${page.page + 1}`}>
                  Next
                </s-link>
              ) : null}
            </s-stack>
          ) : null}
        </s-section>
      )}

      <LinkedElsewhere
        items={page.linkedElsewhere}
        total={page.linkedElsewhereTotal}
        supplierName={page.supplier.name}
      />
    </s-page>
  );
}

// A missing supplier gets its own message; everything else goes to Shopify's boundary, which
// needs to see the responses the auth helpers throw.
export function ErrorBoundary() {
  const error = useRouteError();
  // React Router wraps a thrown Response, so `instanceof Response` would never match here.
  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <s-page heading="Supplier not found">
        <s-section>
          <s-paragraph>
            This supplier doesn&apos;t exist or was removed.{" "}
            <s-link href="/app/suppliers">Back to suppliers</s-link>
          </s-paragraph>
        </s-section>
      </s-page>
    );
  }
  return boundary.error(error);
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
