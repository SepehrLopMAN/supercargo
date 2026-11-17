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
import { NotFoundError, normalizeSupplierName } from "../lib/shop-data";
import { updateSupplierFromForm } from "../lib/suppliers-page";
import { authenticateShop } from "../shop.server";

function notFound(): Response {
  return new Response("Supplier not found", { status: 404 });
}

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { data: shopData } = await authenticateShop(request);
  const supplier = params.id ? await shopData.suppliers.get(params.id) : null;
  // Another shop's supplier id is indistinguishable from one that does not exist.
  if (!supplier) throw notFound();

  const ownSpelling = normalizeSupplierName(supplier.name);
  const savedItems = await shopData.supplierItems.countForSupplier(supplier.id);
  return {
    id: supplier.id,
    name: supplier.name,
    email: supplier.email ?? "",
    leadTimeDays:
      supplier.leadTimeDays === null ? "" : String(supplier.leadTimeDays),
    otherSpellings: supplier.aliases
      .map((alias) => alias.name)
      .filter((name) => name !== ownSpelling),
    savedItems,
  };
};

export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { data: shopData, redirect } = await authenticateShop(request);
  if (!params.id) throw notFound();
  try {
    const result = await updateSupplierFromForm(
      shopData,
      params.id,
      await request.formData(),
    );
    if (result.ok) return redirect("/app/suppliers");
    return data(result, { status: 400 });
  } catch (error) {
    if (error instanceof NotFoundError) throw notFound();
    throw error;
  }
};

export default function EditSupplier() {
  const supplier = useLoaderData<typeof loader>();
  const failed = useActionData<typeof action>();
  const values = failed?.values ?? supplier;
  const errors = failed?.errors ?? {};

  return (
    <s-page heading={supplier.name}>
      <s-section heading="Supplier details">
        <Form method="post">
          <s-stack gap="base">
            {errors.form ? (
              <s-banner tone="critical">{errors.form}</s-banner>
            ) : null}
            <s-text-field
              label="Name"
              name="name"
              defaultValue={values.name}
              error={errors.name}
              required
            />
            <s-email-field
              label="Email"
              name="email"
              details="Leave empty if you don't have one yet."
              defaultValue={values.email}
              error={errors.email}
            />
            <s-number-field
              label="Lead time in days"
              name="leadTimeDays"
              details="Days from placing an order to receiving it."
              min={0}
              max={3650}
              step={1}
              inputMode="numeric"
              defaultValue={values.leadTimeDays}
              error={errors.leadTimeDays}
            />
            <s-stack direction="inline" gap="base">
              <s-button type="submit" variant="primary">
                Save
              </s-button>
              <s-link href="/app/suppliers">Back to suppliers</s-link>
            </s-stack>
          </s-stack>
        </Form>
      </s-section>

      <s-section heading="Items">
        <s-paragraph>
          {supplier.savedItems === 0
            ? "No pack sizes or supplier SKUs saved yet."
            : supplier.savedItems === 1
              ? "1 item has a pack size, supplier SKU or lead time saved."
              : `${supplier.savedItems} items have a pack size, supplier SKU or lead time saved.`}{" "}
          <s-link href={`/app/suppliers/${supplier.id}/items`}>
            Pack sizes and supplier SKUs
          </s-link>
        </s-paragraph>
      </s-section>

      {supplier.otherSpellings.length > 0 ? (
        <s-section heading="Other spellings">
          <s-paragraph>
            These spellings from Shopify are treated as this supplier:{" "}
            {supplier.otherSpellings.join(", ")}.
          </s-paragraph>
        </s-section>
      ) : null}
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
