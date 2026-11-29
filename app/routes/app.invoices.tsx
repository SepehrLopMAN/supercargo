import { useEffect, useRef } from "react";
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
import { ACCEPT_ATTRIBUTE } from "../lib/invoice-file";
import {
  MAX_UPLOAD_REQUEST_BYTES,
  TOO_LARGE_RESULT,
  deleteInvoiceFromForm,
  loadInvoicesPage,
  uploadInvoiceFromForm,
} from "../lib/invoices-page";
import type { InvoiceRow } from "../lib/invoices-page";
import type { LoadProblem } from "../lib/load-problem";
import { listPurchaseOrders } from "../lib/shopify/purchase-orders";
import { PayloadTooLargeError, readFormDataWithLimit } from "../lib/upload";
import { authenticateShop, logLoadFailure } from "../shop.server";
import { CsvDownload } from "../components/csv-download";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { data: shopData, graphql } = await authenticateShop(request);
  return loadInvoicesPage({
    listInvoices: () => shopData.invoices.list(),
    listOrders: () => listPurchaseOrders(graphql),
    deleteExpiredFiles: () => shopData.invoices.deleteExpiredFiles(),
    reportFailure: logLoadFailure,
  });
};

// Two forms post here, told apart by `intent`: "upload" and "delete".
export const action = async ({ request }: ActionFunctionArgs) => {
  const { data: shopData, graphql, redirect } = await authenticateShop(request);
  let form: FormData;
  try {
    form = await readFormDataWithLimit(request, MAX_UPLOAD_REQUEST_BYTES);
  } catch (error) {
    if (!(error instanceof PayloadTooLargeError)) throw error;
    return data(
      { kind: "upload" as const, ...TOO_LARGE_RESULT },
      { status: 413 },
    );
  }

  if (form.get("intent") === "delete") {
    const result = await deleteInvoiceFromForm(shopData, form);
    if (result.ok) return redirect("/app/invoices");
    return data({ kind: "delete" as const, ...result }, { status: 400 });
  }

  const result = await uploadInvoiceFromForm(
    shopData,
    form,
    () => listPurchaseOrders(graphql),
    logLoadFailure,
  );
  if (result.ok) return redirect("/app/invoices");
  return data({ kind: "upload" as const, ...result }, { status: 400 });
};

const STATUS: Record<
  InvoiceRow["status"],
  { label: string; tone: "neutral" | "info" | "success" | "warning" }
> = {
  uploaded: { label: "Uploaded", tone: "neutral" },
  read: { label: "Read", tone: "info" },
  reviewed: { label: "Reviewed", tone: "info" },
  approved: { label: "Approved", tone: "success" },
  unknown: { label: "Unknown", tone: "warning" },
};

const PROBLEMS: Record<LoadProblem, string> = {
  access:
    "The app is missing a permission it needs to read purchase orders. Open the app again from your Shopify admin and approve the permissions it asks for.",
  throttled:
    "Shopify limited how fast the app can read your data. Wait a minute, then reload this page.",
  limit: "This store has more purchase orders than the app can read at once.",
  shopify:
    "Shopify returned an error while the purchase orders were read. Reload the page to try again.",
};

function UploadForm({
  orders,
  values,
  errors,
}: {
  orders: { id: string; label: string }[];
  values: { purchaseOrderId: string };
  errors: { purchaseOrderId?: string; file?: string; form?: string };
}) {
  const navigation = useNavigation();
  const uploading =
    navigation.state === "submitting" &&
    navigation.formData?.get("intent") === "upload";
  const formRef = useRef<HTMLFormElement>(null);
  const finished = useRef(false);
  // Clear the file after a successful upload; keep it chosen after a rejected one.
  useEffect(() => {
    if (uploading) finished.current = true;
    else if (finished.current && Object.keys(errors).length === 0) {
      finished.current = false;
      formRef.current?.reset();
    }
  }, [uploading, errors]);

  if (orders.length === 0) {
    return (
      <s-paragraph>
        There are no purchase orders in Shopify yet. Create the purchase order
        first, then upload the supplier&apos;s invoice for it here.
      </s-paragraph>
    );
  }

  return (
    <Form method="post" encType="multipart/form-data" ref={formRef}>
      <input type="hidden" name="intent" value="upload" />
      <s-stack gap="base">
        {errors.form ? (
          <s-banner tone="critical">{errors.form}</s-banner>
        ) : null}
        <s-select
          label="Purchase order"
          name="purchaseOrderId"
          value={values.purchaseOrderId}
          error={errors.purchaseOrderId}
          placeholder="Choose the order this invoice bills"
          required
        >
          {orders.map((order) => (
            <s-option key={order.id} value={order.id}>
              {order.label}
            </s-option>
          ))}
        </s-select>
        <s-stack gap="small-200">
          <label htmlFor="invoice-file">
            <s-text type="strong">Invoice file</s-text>
          </label>
          <input
            id="invoice-file"
            type="file"
            name="file"
            accept={ACCEPT_ATTRIBUTE}
            required
            aria-describedby="invoice-file-help"
          />
          <s-text color="subdued" id="invoice-file-help">
            PDF, CSV, XLSX, PNG or JPEG, up to 10 MB. The file is deleted 30
            days after the invoice is approved; the invoice lines are kept.
          </s-text>
          {errors.file ? <s-text tone="critical">{errors.file}</s-text> : null}
        </s-stack>
        <s-stack direction="inline" gap="base">
          <s-button type="submit" variant="primary" loading={uploading}>
            Upload
          </s-button>
        </s-stack>
      </s-stack>
    </Form>
  );
}

function InvoiceList({ invoices }: { invoices: InvoiceRow[] }) {
  if (invoices.length === 0) {
    return <s-paragraph>No invoices uploaded yet.</s-paragraph>;
  }
  return (
    <s-table>
      <s-table-header-row>
        <s-table-header listSlot="primary">File</s-table-header>
        <s-table-header listSlot="secondary">Purchase order</s-table-header>
        <s-table-header listSlot="labeled">Status</s-table-header>
        <s-table-header listSlot="labeled">Uploaded</s-table-header>
        <s-table-header listSlot="inline">Delete</s-table-header>
      </s-table-header-row>
      <s-table-body>
        {invoices.map((invoice) => (
          <s-table-row key={invoice.id}>
            <s-table-cell>
              <s-stack gap="small-200">
                <s-link href={`/app/invoices/${invoice.id}`}>
                  {invoice.fileName}
                </s-link>
                <s-text color="subdued">
                  {invoice.fileDeletedOn
                    ? `${invoice.fileType}, file deleted on ${invoice.fileDeletedOn}`
                    : `${invoice.fileType}, ${invoice.fileSize}`}
                </s-text>
              </s-stack>
            </s-table-cell>
            <s-table-cell>{invoice.purchaseOrderName}</s-table-cell>
            <s-table-cell>
              <s-badge tone={STATUS[invoice.status].tone}>
                {STATUS[invoice.status].label}
              </s-badge>
            </s-table-cell>
            <s-table-cell>{invoice.uploadedOn}</s-table-cell>
            <s-table-cell>
              {invoice.canDelete ? (
                <Form method="post" encType="multipart/form-data">
                  <input type="hidden" name="intent" value="delete" />
                  <input type="hidden" name="invoiceId" value={invoice.id} />
                  <s-button
                    type="submit"
                    tone="critical"
                    accessibilityLabel={`Delete ${invoice.fileName}`}
                  >
                    Delete
                  </s-button>
                </Form>
              ) : null}
            </s-table-cell>
          </s-table-row>
        ))}
      </s-table-body>
    </s-table>
  );
}

export default function Invoices() {
  const page = useLoaderData<typeof loader>();
  const failed = useActionData<typeof action>();
  const upload = failed?.kind === "upload" && !failed.ok ? failed : null;
  const deleteError =
    failed?.kind === "delete" && !failed.ok ? failed.error : null;

  return (
    <s-page heading="Invoices">
      <s-section heading="Upload a supplier invoice">
        {page.orders.ok ? (
          <UploadForm
            orders={page.orders.value}
            values={upload?.values ?? { purchaseOrderId: "" }}
            errors={upload?.errors ?? {}}
          />
        ) : (
          <s-banner tone="warning">{PROBLEMS[page.orders.problem]}</s-banner>
        )}
      </s-section>

      <s-section heading="Uploaded invoices">
        <s-stack gap="base">
          {deleteError ? (
            <s-banner tone="critical" heading="The invoice was not deleted">
              {deleteError}
            </s-banner>
          ) : null}
          {page.invoices.length > 0 ? (
            <CsvDownload href="/app/invoices/csv" />
          ) : null}
          <InvoiceList invoices={page.invoices} />
        </s-stack>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
