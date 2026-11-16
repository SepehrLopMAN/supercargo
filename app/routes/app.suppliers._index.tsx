import { useEffect, useRef, useState } from "react";
import type {
  ActionFunctionArgs,
  HeadersFunction,
  LoaderFunctionArgs,
} from "react-router";
import {
  Form,
  data,
  useActionData,
  useLoaderData,
  useNavigation,
} from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import type { LoadProblem } from "../lib/load-problem";
import { NotFoundError } from "../lib/shop-data";
import { listPurchaseOrderSupplierNames } from "../lib/shopify/purchase-orders";
import { getShopName } from "../lib/shopify/shop";
import { listProductVendors } from "../lib/shopify/vendors";
import type { NameSource } from "../lib/supplier-names";
import {
  addSpellingsFromForm,
  createSupplierFromForm,
  loadSuppliersPage,
} from "../lib/suppliers-page";
import type {
  SuggestionRow,
  SupplierFormErrors,
  SupplierFormValues,
  SupplierRow,
} from "../lib/suppliers-page";
import { authenticateShop, logLoadFailure } from "../shop.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { data: shopData, graphql } = await authenticateShop(request);
  return loadSuppliersPage({
    listSuppliers: () => shopData.suppliers.listWithAliases(),
    listVendors: () => listProductVendors(graphql),
    listOrderSupplierNames: () => listPurchaseOrderSupplierNames(graphql),
    getShopName: () => getShopName(graphql),
    reportFailure: logLoadFailure,
  });
};

/** What the page shows after a rejected submission. */
type Failure =
  | { kind: "form"; values: SupplierFormValues; errors: SupplierFormErrors }
  | { kind: "row"; heading: string; message: string };

function rejected(failure: Failure) {
  return data(failure, { status: 400 });
}

// Three forms post here, told apart by `intent`:
//   "add"      the form at the bottom of the page
//   "suggest"  the Add button next to a name found in Shopify
//   "same"     "Same as <supplier>": saves a found name as a spelling of a saved supplier
export const action = async ({ request }: ActionFunctionArgs) => {
  const { data: shopData, redirect } = await authenticateShop(request);
  const form = await request.formData();
  const intent = form.get("intent");

  if (intent === "same") {
    try {
      const result = await addSpellingsFromForm(shopData, form);
      if (result.ok) return redirect("/app/suppliers");
      return rejected({
        kind: "row",
        heading: "The spelling was not saved",
        message: result.error,
      });
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      return rejected({
        kind: "row",
        heading: "The spelling was not saved",
        message: "That supplier no longer exists. Reload the page.",
      });
    }
  }

  const result = await createSupplierFromForm(shopData, form);
  if (result.ok) return redirect("/app/suppliers");
  if (intent === "suggest") {
    return rejected({
      kind: "row",
      heading: `${result.values.name || "The supplier"} was not added`,
      message: Object.values(result.errors).join(" "),
    });
  }
  return rejected({
    kind: "form",
    values: result.values,
    errors: result.errors,
  });
};

const SOURCE_LABEL: Record<NameSource, string> = {
  vendor: "Product vendor",
  purchase_order: "Purchase orders",
};

const PROBLEMS: Record<LoadProblem, string> = {
  access:
    "The app is missing a permission it needs to read supplier names from Shopify. Open the app again from your Shopify admin and approve the permissions it asks for.",
  throttled:
    "Shopify limited how fast the app can read your data. Wait a minute, then reload this page to see every supplier name found in Shopify.",
  limit:
    "This store has more products or purchase orders than this page reads, so some supplier names from Shopify are not shown.",
  shopify:
    "Shopify returned an error, so some supplier names found in Shopify are not shown. Reload the page to try again.",
};

function Sources({
  sources,
  incomplete,
}: {
  sources: NameSource[];
  /** Shopify could not be read in full, so "nothing found" is not known. */
  incomplete: boolean;
}) {
  if (sources.length === 0) {
    return (
      <s-text color="subdued">
        {incomplete ? "Not checked" : "Not found in Shopify"}
      </s-text>
    );
  }
  return (
    <s-stack direction="inline" gap="small-200">
      {sources.map((source) => (
        <s-badge key={source} tone="neutral">
          {SOURCE_LABEL[source]}
        </s-badge>
      ))}
    </s-stack>
  );
}

function SavedSuppliers({
  suppliers,
  incomplete,
}: {
  suppliers: SupplierRow[];
  incomplete: boolean;
}) {
  if (suppliers.length === 0) {
    return (
      <s-section heading="Your suppliers">
        <s-paragraph>
          No suppliers saved yet. Add the ones found in Shopify below, or enter
          one yourself.
        </s-paragraph>
      </s-section>
    );
  }
  return (
    <s-section heading="Your suppliers">
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Supplier</s-table-header>
          <s-table-header listSlot="secondary">Email</s-table-header>
          <s-table-header listSlot="labeled">Lead time</s-table-header>
          <s-table-header listSlot="labeled">In Shopify as</s-table-header>
          <s-table-header listSlot="inline">Edit</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {suppliers.map((supplier) => (
            <s-table-row key={supplier.id}>
              <s-table-cell>
                <s-stack gap="small-200">
                  <s-text>{supplier.name}</s-text>
                  {supplier.alsoWrittenAs.length > 0 ? (
                    <s-text color="subdued">
                      {`Also written as ${supplier.alsoWrittenAs.join(", ")}`}
                    </s-text>
                  ) : null}
                </s-stack>
              </s-table-cell>
              <s-table-cell>
                {supplier.email ?? (
                  <s-badge tone="warning">Missing email</s-badge>
                )}
              </s-table-cell>
              <s-table-cell>
                {supplier.leadTimeDays === null
                  ? "—"
                  : supplier.leadTimeDays === 1
                    ? "1 day"
                    : `${supplier.leadTimeDays} days`}
              </s-table-cell>
              <s-table-cell>
                <Sources sources={supplier.sources} incomplete={incomplete} />
              </s-table-cell>
              <s-table-cell>
                <s-link href={`/app/suppliers/${supplier.id}`}>Edit</s-link>
              </s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
    </s-section>
  );
}

function SuggestionActions({ suggestion }: { suggestion: SuggestionRow }) {
  const spellings = [suggestion.name, ...suggestion.otherSpellings];
  return (
    <s-stack direction="inline" gap="small-200">
      {suggestion.similarTo.map((supplier) => (
        <Form method="post" key={supplier.id}>
          <input type="hidden" name="intent" value="same" />
          <input type="hidden" name="supplierId" value={supplier.id} />
          {spellings.map((spelling) => (
            <input
              key={spelling}
              type="hidden"
              name="spelling"
              value={spelling}
            />
          ))}
          <s-button type="submit">{`Same as ${supplier.name}`}</s-button>
        </Form>
      ))}
      <Form method="post">
        <input type="hidden" name="intent" value="suggest" />
        <input type="hidden" name="name" value={suggestion.name} />
        {suggestion.otherSpellings.map((spelling) => (
          <input
            key={spelling}
            type="hidden"
            name="spelling"
            value={spelling}
          />
        ))}
        <s-button type="submit" accessibilityLabel={`Add ${suggestion.name}`}>
          {suggestion.similarTo.length > 0 ? "Add as new" : "Add"}
        </s-button>
      </Form>
    </s-stack>
  );
}

function Suggestions({ suggestions }: { suggestions: SuggestionRow[] }) {
  if (suggestions.length === 0) return null;
  return (
    <s-section heading="Found in Shopify, not saved yet">
      <s-paragraph>
        These names appear as a product vendor or on a purchase order. Different
        spellings of the same name are grouped. Add the ones you buy from, then
        give them an email address and a lead time.
      </s-paragraph>
      <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Name</s-table-header>
          <s-table-header listSlot="labeled">Found as</s-table-header>
          <s-table-header listSlot="inline">Add</s-table-header>
        </s-table-header-row>
        <s-table-body>
          {suggestions.map((suggestion) => (
            <s-table-row key={suggestion.name}>
              <s-table-cell>
                <s-stack gap="small-200">
                  <s-text>{suggestion.name}</s-text>
                  {suggestion.otherSpellings.length > 0 ? (
                    <s-text color="subdued">
                      {`Also written as ${suggestion.otherSpellings.join(", ")}`}
                    </s-text>
                  ) : null}
                  {suggestion.similarTo.length > 0 ? (
                    <s-text color="subdued">
                      {`May be the same as ${suggestion.similarTo
                        .map((supplier) => supplier.name)
                        .join(" or ")}`}
                    </s-text>
                  ) : null}
                </s-stack>
              </s-table-cell>
              <s-table-cell>
                <Sources sources={suggestion.sources} incomplete={false} />
              </s-table-cell>
              <s-table-cell>
                <SuggestionActions suggestion={suggestion} />
              </s-table-cell>
            </s-table-row>
          ))}
        </s-table-body>
      </s-table>
    </s-section>
  );
}

/**
 * A number that changes each time the bottom form is saved, used as its React key so its
 * fields start empty again. Adding a supplier from a suggestion row does not change it, so
 * whatever is being typed in the bottom form survives that.
 */
function useAddFormKey(rejected: boolean): number {
  const navigation = useNavigation();
  const [key, setKey] = useState(0);
  const pending = useRef(false);
  const submittingAddForm = navigation.formData?.get("intent") === "add";

  useEffect(() => {
    if (submittingAddForm) {
      pending.current = true;
    } else if (navigation.state === "idle" && pending.current) {
      pending.current = false;
      if (!rejected) setKey((current) => current + 1);
    }
  }, [navigation.state, submittingAddForm, rejected]);

  return key;
}

export default function Suppliers() {
  const page = useLoaderData<typeof loader>();
  const failure = useActionData<typeof action>();
  const formErrors = failure?.kind === "form" ? failure.errors : {};
  const formValues = failure?.kind === "form" ? failure.values : undefined;
  const addFormKey = useAddFormKey(failure?.kind === "form");
  const { missingEmail } = page;
  const incomplete = page.shopifyProblem !== null;

  return (
    <s-page heading="Suppliers">
      {failure?.kind === "row" ? (
        <s-banner tone="critical" heading={failure.heading}>
          {failure.message}
        </s-banner>
      ) : null}

      {page.shopifyProblem ? (
        <s-banner
          tone="warning"
          heading="Some names from Shopify couldn't be loaded"
        >
          {PROBLEMS[page.shopifyProblem]}
        </s-banner>
      ) : null}

      {missingEmail > 0 ? (
        <s-banner tone="warning">
          {missingEmail === 1
            ? "1 supplier has no email address."
            : `${missingEmail} suppliers have no email address.`}
        </s-banner>
      ) : null}

      <SavedSuppliers suppliers={page.suppliers} incomplete={incomplete} />
      <Suggestions suggestions={page.suggestions} />

      <s-section heading="Add a supplier">
        <Form method="post" key={addFormKey}>
          <input type="hidden" name="intent" value="add" />
          <s-stack gap="base">
            {formErrors.form ? (
              <s-banner tone="critical">{formErrors.form}</s-banner>
            ) : null}
            <s-text-field
              label="Name"
              name="name"
              defaultValue={formValues?.name}
              error={formErrors.name}
              required
            />
            <s-email-field
              label="Email"
              name="email"
              defaultValue={formValues?.email}
              error={formErrors.email}
            />
            <s-number-field
              label="Lead time in days"
              name="leadTimeDays"
              details="Days from placing an order to receiving it."
              min={0}
              max={3650}
              step={1}
              inputMode="numeric"
              defaultValue={formValues?.leadTimeDays}
              error={formErrors.leadTimeDays}
            />
            <s-button type="submit" variant="primary">
              Add supplier
            </s-button>
          </s-stack>
        </Form>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
