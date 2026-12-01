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
  useNavigation,
  useRouteError,
} from "react-router";
import { useState } from "react";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { approveInvoice, closingView, supplierEmailFor } from "../lib/invoice-approve";
import type { ClosingView } from "../lib/invoice-approve";
import { costUpdatePlan, stateNote, updateCosts } from "../lib/cost-update";
import type { CostReads, CostUpdatePlan } from "../lib/cost-update";
import { localInvoiceReader } from "../lib/invoice-reader";
import {
  decideOnFlag,
  isUnsure,
  loadReviewPage,
  parseValuesForm,
  refreshStatus,
  storedValues,
  valuesFromReading,
} from "../lib/invoice-review";
import type {
  FormErrors,
  ReviewFlag,
  ReviewSources,
  StoredLine,
  ValueHeader,
} from "../lib/invoice-review";
import type { LoadProblem } from "../lib/load-problem";
import { formatMoney } from "../lib/money";
import { NotFoundError, ValidationError } from "../lib/shop-data";
import type { ShopData } from "../lib/shop-data";
import { getPurchaseOrders } from "../lib/shopify/purchase-orders";
import { ShopifyAccessError, ShopifyApiError } from "../lib/shopify/client";
import { getInventoryItems, updateUnitCost } from "../lib/shopify/inventory";
import { getShopCurrency } from "../lib/shopify/shop";
import type { AdminGraphql } from "../lib/shopify/client";
import { listShipmentsForPurchaseOrder } from "../lib/shopify/shipments";
import { authenticateShop, logLoadFailure } from "../shop.server";

function notFound(): Response {
  return new Response("Invoice not found", { status: 404 });
}

function sources(shopData: ShopData, graphql: AdminGraphql): ReviewSources {
  return {
    getOrder: async (id) => (await getPurchaseOrders(graphql, [id]))[0] ?? null,
    listShipments: (id) => listShipmentsForPurchaseOrder(graphql, id),
    savedSupplierSkus: async (ids) => {
      const links = await shopData.supplierItems.listForItems(ids);
      const skus = new Map<string, string>();
      for (const link of links) {
        if (link.supplierSku) skus.set(link.inventoryItemId, link.supplierSku);
      }
      return skus;
    },
  };
}

function costReads(graphql: AdminGraphql): CostReads {
  return {
    unitCosts: async (ids) => {
      const items = await getInventoryItems(graphql, ids);
      return new Map([...items].map(([id, item]) => [id, item.unitCost]));
    },
    shopCurrency: () => getShopCurrency(graphql),
  };
}

const NEEDS_WRITE_PERMISSION =
  "The app needs your permission to update item costs. Open the app again from your Shopify admin and approve the permission it asks for.";

/** The cost step of the page: before approval, the confirmation, done, or why it can't load. */
type CostStep =
  | { state: "none" }
  | { state: "after_approval" }
  | { state: "confirm"; plan: CostUpdatePlan }
  | { state: "done"; on: string }
  | { state: "problem"; message: string };

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  const { data: shopData, graphql } = await authenticateShop(request);
  const invoice = params.id ? await shopData.invoices.get(params.id) : null;
  // Another shop's invoice id is indistinguishable from one that does not exist.
  if (!invoice) throw notFound();
  const page = await loadReviewPage(invoice, {
    ...sources(shopData, graphql),
    reportFailure: logLoadFailure,
  });
  let closing: ClosingView | null = null;
  if (page.state === "ready") {
    const input = {
      invoiceNo: page.values.header.invoiceNo,
      invoiceDate: page.values.header.invoiceDate,
      purchaseOrderName: invoice.purchaseOrderName,
      lines: page.values.lines,
      review: page.review,
    };
    const email =
      page.review.disputedFlags > 0
        ? supplierEmailFor(page.supplierName, await shopData.suppliers.listWithAliases())
        : null;
    closing = closingView(input, email);
  }
  let costs: CostStep = { state: "none" };
  if (closing && closing.costChanges.length > 0) {
    if (invoice.status !== "approved") {
      costs = { state: "after_approval" };
    } else if (invoice.costsUpdatedAt) {
      costs = { state: "done", on: invoice.costsUpdatedAt.toISOString().slice(0, 10) };
    } else {
      try {
        const plan = await costUpdatePlan(
          invoice,
          sources(shopData, graphql),
          costReads(graphql),
        );
        costs = plan
          ? { state: "confirm", plan }
          : { state: "problem", message: "The purchase order no longer exists in Shopify." };
      } catch (error) {
        if (!(error instanceof ShopifyApiError)) throw error;
        logLoadFailure(`unit costs for invoice ${invoice.id}`, error);
        costs = {
          state: "problem",
          message:
            "Shopify could not be reached to read the current costs. Reload the page in a minute.",
        };
      }
    }
  }
  return {
    invoice: {
      id: invoice.id,
      status: invoice.status,
      fileName: invoice.fileName,
      purchaseOrderName: invoice.purchaseOrderName,
      hasFile: invoice.storageKey !== null,
      approvedOn: invoice.approvedAt?.toISOString().slice(0, 10) ?? null,
    },
    page,
    closing,
    costs,
  };
};

// Five forms post here, told apart by `intent`: "read", "save", "decide", "approve" and
// "update-costs".
export const action = async ({ request, params }: ActionFunctionArgs) => {
  const { data: shopData, graphql } = await authenticateShop(request);
  const id = params.id;
  if (!id) throw notFound();
  const form = await request.formData();
  const intent = form.get("intent");
  const src = sources(shopData, graphql);
  try {
    if (intent === "read") {
      const file = await shopData.invoices.readFile(id);
      const result = await localInvoiceReader().read({
        bytes: file.bytes,
        kind: file.fileType,
      });
      await shopData.invoices.saveValues(
        id,
        valuesFromReading(result),
        "invoice.read",
      );
      await refreshStatus(shopData.invoices, id, src);
      return {
        kind: "read" as const,
        ok: true as const,
        method: result.method,
        warnings: result.warnings.map((w) => w.message),
      };
    }
    if (intent === "save") {
      const invoice = await shopData.invoices.get(id);
      if (!invoice) throw notFound();
      const parsed = parseValuesForm(form, storedValues(invoice).lines);
      if (!parsed.ok) {
        return data(
          { kind: "save" as const, ok: false as const, errors: parsed.errors },
          { status: 400 },
        );
      }
      await shopData.invoices.saveValues(id, parsed.values, "invoice.correct");
      await refreshStatus(shopData.invoices, id, src);
      return { kind: "save" as const, ok: true as const };
    }
    if (intent === "decide") {
      const result = await decideOnFlag(shopData.invoices, id, form, src);
      if (result.ok) return { kind: "decide" as const, ok: true as const };
      return data(
        {
          kind: "decide" as const,
          ok: false as const,
          flagKey: String(form.get("flagKey") ?? ""),
          error: result.error,
        },
        { status: 400 },
      );
    }
    if (intent === "approve") {
      const result = await approveInvoice(shopData.invoices, id, src);
      if (result.ok) return { kind: "approve" as const, ok: true as const };
      return data(
        { kind: "other" as const, ok: false as const, error: result.error },
        { status: 400 },
      );
    }
    if (intent === "update-costs") {
      const result = await updateCosts(
        shopData.invoices,
        id,
        src,
        costReads(graphql),
        (itemId, cost) => updateUnitCost(graphql, itemId, cost),
      );
      if (result.ok) {
        return {
          kind: "costs" as const,
          ok: true as const,
          updated: result.summary.updated.length,
        };
      }
      return data(
        { kind: "other" as const, ok: false as const, error: result.error },
        { status: 400 },
      );
    }
    return data(
      { kind: "other" as const, ok: false as const, error: "Unknown action" },
      { status: 400 },
    );
  } catch (error) {
    if (error instanceof NotFoundError) {
      return data(
        {
          kind: "other" as const,
          ok: false as const,
          error:
            "The invoice file is no longer stored. Enter the invoice by hand below.",
        },
        { status: 404 },
      );
    }
    if (error instanceof ShopifyAccessError && intent === "update-costs") {
      logLoadFailure(`unit cost update for invoice ${id}`, error);
      return data(
        { kind: "other" as const, ok: false as const, error: NEEDS_WRITE_PERMISSION },
        { status: 403 },
      );
    }
    if (error instanceof ShopifyApiError) {
      logLoadFailure(`purchase order for invoice ${id}`, error);
      return data(
        {
          kind: "other" as const,
          ok: false as const,
          error: "Shopify could not be reached to check the order. Try again in a minute.",
        },
        { status: 503 },
      );
    }
    if (error instanceof ValidationError) {
      return data(
        { kind: "other" as const, ok: false as const, error: error.message },
        { status: 400 },
      );
    }
    throw error;
  }
};

const PROBLEMS: Record<LoadProblem, string> = {
  access:
    "The app is missing a permission it needs to read purchase orders. Open the app again from your Shopify admin and approve the permissions it asks for.",
  throttled:
    "Shopify limited how fast the app can read your data. Wait a minute, then reload this page.",
  limit: "This purchase order is larger than the app can read at once.",
  shopify:
    "Shopify returned an error while the purchase order was read. Reload the page to try again.",
};

const HEADER_LABELS: Record<keyof ValueHeader, string> = {
  invoiceNo: "Invoice number",
  invoiceDate: "Invoice date (YYYY-MM-DD)",
  currency: "Currency",
  subtotal: "Subtotal",
  tax: "Tax",
  shipping: "Shipping",
  total: "Total",
};

const LINE_COLUMNS = [
  ["description", "Description"],
  ["supplierSku", "Supplier SKU"],
  ["quantity", "Quantity"],
  ["unitPrice", "Unit price"],
  ["lineTotal", "Line total"],
] as const;

function money(amount: string | null, currency: string): string {
  return amount === null ? "–" : formatMoney({ amount, currencyCode: currency });
}

function ValuesForm({
  header,
  lines,
  errors,
  editable,
}: {
  header: ValueHeader;
  lines: StoredLine[];
  errors: FormErrors;
  editable: boolean;
}) {
  const navigation = useNavigation();
  const saving =
    navigation.state === "submitting" &&
    navigation.formData?.get("intent") === "save";
  // The blank last row adds a line when something is typed in it.
  const rows: (StoredLine | null)[] = editable ? [...lines, null] : lines;
  return (
    <Form method="post">
      <input type="hidden" name="intent" value="save" />
      <s-stack gap="base">
        {errors.form ? <s-banner tone="critical">{errors.form}</s-banner> : null}
        <s-grid gridTemplateColumns="repeat(auto-fill, minmax(180px, 1fr))" gap="base">
          {(Object.keys(HEADER_LABELS) as (keyof ValueHeader)[]).map((field) => (
            <s-text-field
              key={field}
              label={HEADER_LABELS[field]}
              name={`header.${field}`}
              defaultValue={header[field] ?? ""}
              error={errors[`header.${field}`]}
              disabled={!editable}
            />
          ))}
        </s-grid>
        <s-table>
          <s-table-header-row>
            {LINE_COLUMNS.map(([, label]) => (
              <s-table-header key={label}>{label}</s-table-header>
            ))}
            <s-table-header>Check</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {rows.map((line, i) => (
              <s-table-row key={line?.id ?? "new"}>
                {LINE_COLUMNS.map(([field, label], column) => (
                  <s-table-cell key={field}>
                    {column === 0 ? (
                      <input type="hidden" name={`line.${i}.id`} value={line?.id ?? ""} />
                    ) : null}
                    <s-text-field
                      label={line ? `${label}, line ${i + 1}` : `${label}, new line`}
                      labelAccessibilityVisibility="exclusive"
                      name={`line.${i}.${field}`}
                      defaultValue={line?.[field] ?? ""}
                      error={errors[`line.${i}.${field}`]}
                      disabled={!editable}
                    />
                  </s-table-cell>
                ))}
                <s-table-cell>
                  {line === null ? (
                    <s-text color="subdued">New line</s-text>
                  ) : (
                    <s-stack gap="small-200">
                      {isUnsure(line) ? (
                        <s-badge tone="warning">Check: read with low confidence</s-badge>
                      ) : null}
                      {editable ? (
                        <s-checkbox name={`line.${i}.remove`} label="Remove" value="on" />
                      ) : null}
                    </s-stack>
                  )}
                </s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        {editable ? (
          <s-stack direction="inline" gap="base">
            <s-button type="submit" variant="primary" loading={saving}>
              Save and check again
            </s-button>
          </s-stack>
        ) : null}
      </s-stack>
    </Form>
  );
}

function DecisionForm({
  flag,
  editable,
  error,
}: {
  flag: ReviewFlag;
  editable: boolean;
  error: string | null;
}) {
  if (!editable) {
    return flag.decision ? (
      <s-text>
        {flag.decision.decision === "accept" ? "Accepted" : "Disputed"}
        {flag.decision.note ? `: ${flag.decision.note}` : ""}
      </s-text>
    ) : null;
  }
  return (
    <Form method="post">
      <input type="hidden" name="intent" value="decide" />
      <input type="hidden" name="flagKey" value={flag.key} />
      <s-stack gap="small-200">
        {flag.decision ? (
          <s-badge tone={flag.decision.decision === "accept" ? "success" : "warning"}>
            {flag.decision.decision === "accept" ? "Accepted" : "Disputed"}
          </s-badge>
        ) : (
          <s-badge tone="neutral">Open</s-badge>
        )}
        <s-text-field
          label="Note (needed to dispute)"
          name="note"
          defaultValue={flag.decision?.note ?? ""}
          error={error ?? undefined}
        />
        <s-select
          label="Decision"
          name="decision"
          value={flag.decision?.decision ?? "accept"}
        >
          <s-option value="accept">Accept</s-option>
          <s-option value="dispute">Dispute</s-option>
        </s-select>
        <s-stack direction="inline" gap="small-200">
          <s-button type="submit">Save decision</s-button>
        </s-stack>
      </s-stack>
    </Form>
  );
}

function FlagList({
  flags,
  currency,
  editable,
  failed,
}: {
  flags: ReviewFlag[];
  currency: string;
  editable: boolean;
  failed: { flagKey: string; error: string } | null;
}) {
  return (
    <s-stack gap="base">
      {flags.map((flag) => (
        <s-box key={flag.key} padding="small" border="base" borderRadius="base">
          <s-stack gap="small-200">
            <s-text type="strong">{flag.text}</s-text>
            {flag.amount !== null ? (
              <s-text color="subdued">Amount at stake: {money(flag.amount, currency)}</s-text>
            ) : null}
            <DecisionForm
              flag={flag}
              editable={editable}
              error={failed?.flagKey === flag.key ? failed.error : null}
            />
          </s-stack>
        </s-box>
      ))}
    </s-stack>
  );
}

const PAIRED_BY = {
  supplier_sku: "matched by supplier SKU",
  sku: "matched by SKU",
  description: "matched by description",
} as const;

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  }
  return (
    <s-stack direction="inline" gap="small-200" alignItems="center">
      <s-button onClick={copy}>Copy text</s-button>
      {copied === "yes" ? <s-text color="subdued">Copied</s-text> : null}
      {copied === "failed" ? (
        <s-text tone="critical">Copying was blocked: select the text and copy it.</s-text>
      ) : null}
    </s-stack>
  );
}

function Closing({
  closing,
  costs,
  approvedOn,
  currency,
}: {
  closing: ClosingView;
  costs: CostStep;
  approvedOn: string | null;
  currency: string;
}) {
  const navigation = useNavigation();
  const approving =
    navigation.state === "submitting" &&
    navigation.formData?.get("intent") === "approve";
  return (
    <>
      <s-section heading={approvedOn ? "Approved" : "Approve"}>
        {approvedOn ? (
          <s-paragraph>
            {`Approved on ${approvedOn}. The invoice is locked; the file is deleted 30 days after approval and its lines are kept.`}
          </s-paragraph>
        ) : closing.openFlags > 0 ? (
          <s-paragraph>
            {closing.openFlags === 1
              ? "Accept or dispute the last open difference above, then approve."
              : `Accept or dispute each difference above, then approve: ${closing.openFlags} are still open.`}
          </s-paragraph>
        ) : (
          <Form method="post">
            <s-stack gap="base">
              <s-paragraph>
                Every difference has a decision. Approving locks the invoice
                and records who approved it. Nothing is changed in Shopify:
                accepted prices are written as unit costs in a separate step
                after approval.
              </s-paragraph>
              <input type="hidden" name="intent" value="approve" />
              <s-button type="submit" variant="primary" loading={approving}>
                Approve invoice
              </s-button>
            </s-stack>
          </Form>
        )}
      </s-section>

      <CostSection costs={costs} closing={closing} currency={currency} />

      {closing.dispute ? (
        <s-section heading="Dispute summary for the supplier">
          <s-stack gap="base">
            <s-paragraph>
              {closing.dispute.emailKnown
                ? "Ready to send. Copy it, or open it in your own email app."
                : "Ready to send. No email is saved for this supplier, so add the address in your email app."}
              {closing.dispute.bodyIncluded
                ? ""
                : " The text is too long for an email link: copy it and paste it into the message."}
            </s-paragraph>
            <s-text type="strong">{closing.dispute.subject}</s-text>
            <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", margin: 0 }}>
              {closing.dispute.body}
            </pre>
            <s-stack direction="inline" gap="base">
              <CopyButton text={`${closing.dispute.subject}\n\n${closing.dispute.body}`} />
              <s-button href={closing.dispute.mailto} target="_blank">
                Send from your email
              </s-button>
            </s-stack>
          </s-stack>
        </s-section>
      ) : null}
    </>
  );
}

function CostSection({
  costs,
  closing,
  currency,
}: {
  costs: CostStep;
  closing: ClosingView;
  currency: string;
}) {
  const navigation = useNavigation();
  const updating =
    navigation.state === "submitting" &&
    navigation.formData?.get("intent") === "update-costs";
  if (costs.state === "none") return null;
  if (costs.state === "done") {
    return (
      <s-section heading="Unit costs">
        <s-paragraph>
          {`The accepted prices were written to Shopify as unit costs on ${costs.on}. The audit log lists each change.`}
        </s-paragraph>
      </s-section>
    );
  }
  if (costs.state === "problem") {
    return (
      <s-section heading="Unit costs to update in Shopify">
        <s-banner tone="warning">{costs.message}</s-banner>
      </s-section>
    );
  }
  if (costs.state === "after_approval") {
    return (
      <s-section heading="Unit costs to update in Shopify">
        <s-stack gap="base">
          <s-paragraph>
            You accepted these prices. After you approve the invoice, you can
            write them to Shopify as unit costs in one step.
          </s-paragraph>
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Item</s-table-header>
              <s-table-header listSlot="secondary">SKU</s-table-header>
              <s-table-header listSlot="labeled">Cost on the order</s-table-header>
              <s-table-header listSlot="labeled">Accepted price</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {closing.costChanges.map((change) => (
                <s-table-row key={`${change.item}:${change.sku ?? ""}:${change.to}`}>
                  <s-table-cell>{change.item}</s-table-cell>
                  <s-table-cell>{change.sku ?? "–"}</s-table-cell>
                  <s-table-cell>{money(change.from, currency)}</s-table-cell>
                  <s-table-cell>{money(change.to, currency)}</s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
        </s-stack>
      </s-section>
    );
  }
  const { plan } = costs;
  return (
    <s-section heading="Update unit costs in Shopify">
      <s-stack gap="base">
        <s-paragraph>
          {plan.toWrite > 0
            ? `These are the changes to your Shopify unit costs. Only the rows marked "Will update" are changed (${plan.toWrite}).`
            : "Nothing needs to change in Shopify: every row below is already set or has to be handled by hand."}
        </s-paragraph>
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Item</s-table-header>
            <s-table-header listSlot="secondary">SKU</s-table-header>
            <s-table-header listSlot="labeled">Cost in Shopify now</s-table-header>
            <s-table-header listSlot="labeled">New cost</s-table-header>
            <s-table-header listSlot="labeled">What happens</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {plan.rows.map((row) => (
              <s-table-row key={`${row.inventoryItemId ?? row.item}:${row.to}`}>
                <s-table-cell>{row.item}</s-table-cell>
                <s-table-cell>{row.sku ?? "–"}</s-table-cell>
                <s-table-cell>
                  {row.current === null ? "Not set" : money(row.current, plan.shopCurrency)}
                </s-table-cell>
                <s-table-cell>{money(row.to, currency)}</s-table-cell>
                <s-table-cell>{stateNote(row.state) ?? "Will update"}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
        <Form method="post">
          <input type="hidden" name="intent" value="update-costs" />
          <s-button type="submit" variant="primary" loading={updating}>
            {plan.toWrite > 0
              ? `Update ${plan.toWrite} ${plan.toWrite === 1 ? "cost" : "costs"} in Shopify`
              : "Mark as done"}
          </s-button>
        </Form>
      </s-stack>
    </s-section>
  );
}

export default function InvoiceReview() {
  const { invoice, page, closing, costs } = useLoaderData<typeof loader>();
  const result = useActionData<typeof action>();
  const navigation = useNavigation();
  const reading =
    navigation.state === "submitting" &&
    navigation.formData?.get("intent") === "read";
  const editable = invoice.status !== "approved";
  const saveErrors = result?.kind === "save" && !result.ok ? result.errors : {};
  const decideFailed =
    result?.kind === "decide" && !result.ok
      ? { flagKey: result.flagKey, error: result.error }
      : null;
  const otherError = result?.kind === "other" && !result.ok ? result.error : null;
  const values = page.values;

  return (
    <s-page heading={`Invoice ${values.header.invoiceNo ?? invoice.fileName}`}>
      <s-link slot="breadcrumb-actions" href="/app/invoices">
        Invoices
      </s-link>
      {otherError ? <s-banner tone="critical">{otherError}</s-banner> : null}
      {result?.kind === "approve" && result.ok ? (
        <s-banner tone="success">The invoice is approved.</s-banner>
      ) : null}
      {result?.kind === "costs" && result.ok ? (
        <s-banner tone="success">
          {result.updated === 0
            ? "Nothing needed to change in Shopify."
            : `Updated ${result.updated} unit ${result.updated === 1 ? "cost" : "costs"} in Shopify.`}
        </s-banner>
      ) : null}
      {result?.kind === "read" && result.ok ? (
        <s-banner tone={result.warnings.length > 0 ? "warning" : "success"}>
          {result.method === "none"
            ? "Nothing could be read from the file. Enter the invoice below."
            : "The file was read. Check the values below, especially the marked lines."}
          {result.warnings.map((w) => (
            <s-paragraph key={w}>{w}</s-paragraph>
          ))}
        </s-banner>
      ) : null}

      {page.state === "unread" ? (
        <s-section heading="Read the invoice">
          <s-stack gap="base">
            <s-paragraph>
              Read the values from {invoice.fileName}, or type them in below and
              save.
            </s-paragraph>
            {invoice.hasFile ? (
              <Form method="post">
                <input type="hidden" name="intent" value="read" />
                <s-button type="submit" variant="primary" loading={reading}>
                  Read the file
                </s-button>
              </Form>
            ) : null}
          </s-stack>
        </s-section>
      ) : null}
      {page.state === "order_missing" ? (
        <s-banner tone="warning">
          Purchase order {invoice.purchaseOrderName} no longer exists in
          Shopify, so the invoice can&apos;t be compared with it.
        </s-banner>
      ) : null}
      {page.state === "problem" ? (
        <s-banner tone="warning">{PROBLEMS[page.problem]}</s-banner>
      ) : null}

      {page.state === "ready" ? (
        <>
          <s-section heading="Summary">
            <s-grid gridTemplateColumns="repeat(auto-fill, minmax(200px, 1fr))" gap="base">
              <s-stack gap="small-200">
                <s-text color="subdued">Supplier</s-text>
                <s-text>{page.supplierName ?? "Not set on the order"}</s-text>
              </s-stack>
              <s-stack gap="small-200">
                <s-text color="subdued">Invoice</s-text>
                <s-text>
                  {values.header.invoiceNo ?? "No number"} ·{" "}
                  {values.header.invoiceDate ?? "no date"}
                </s-text>
              </s-stack>
              <s-stack gap="small-200">
                <s-text color="subdued">Purchase order</s-text>
                <s-text>
                  {invoice.purchaseOrderName}
                  {page.orderStatus === "DRAFT" ? " (draft)" : ""}
                </s-text>
              </s-stack>
              <s-stack gap="small-200">
                <s-text color="subdued">Invoice total / subtotal</s-text>
                <s-text>
                  {money(values.header.total, page.review.currency)} /{" "}
                  {money(values.header.subtotal, page.review.currency)}
                </s-text>
              </s-stack>
              <s-stack gap="small-200">
                <s-text color="subdued">Order at cost / accepted at cost</s-text>
                <s-text>
                  {money(page.review.orderTotal, page.review.currency)} /{" "}
                  {money(page.review.acceptedTotal, page.review.currency)}
                </s-text>
              </s-stack>
              <s-stack gap="small-200">
                <s-text color="subdued">Open differences</s-text>
                <s-text type="strong">{page.review.openFlags}</s-text>
              </s-stack>
              <s-stack gap="small-200">
                <s-text color="subdued">
                  In dispute ({page.review.disputedFlags})
                </s-text>
                <s-text type="strong">
                  {money(page.review.amountInDispute, page.review.currency)}
                </s-text>
              </s-stack>
            </s-grid>
          </s-section>

          <s-section heading="Invoice against order">
            <s-stack gap="base">
              {page.review.invoiceFlags.length > 0 ? (
                <FlagList
                  flags={page.review.invoiceFlags}
                  currency={page.review.currency}
                  editable={editable}
                  failed={decideFailed}
                />
              ) : null}
              <s-table>
                <s-table-header-row>
                  <s-table-header listSlot="primary">Invoice line</s-table-header>
                  <s-table-header listSlot="secondary">Order line</s-table-header>
                  <s-table-header>Billed / expected</s-table-header>
                  <s-table-header>Differences</s-table-header>
                </s-table-header-row>
                <s-table-body>
                  {page.review.rows.map((row) => {
                    const line = values.lines.find((l) => l.id === row.lineId);
                    return (
                      <s-table-row key={row.lineId}>
                        <s-table-cell>
                          <s-stack gap="small-200">
                            <s-text>{line?.description ?? line?.supplierSku ?? "–"}</s-text>
                            <s-text color="subdued">
                              {line?.quantity ?? "?"} ×{" "}
                              {money(line?.unitPrice ?? null, page.review.currency)}
                              {line?.supplierSku ? ` · ${line.supplierSku}` : ""}
                            </s-text>
                            {line && isUnsure(line) ? (
                              <s-badge tone="warning">Check: low confidence</s-badge>
                            ) : null}
                          </s-stack>
                        </s-table-cell>
                        <s-table-cell>
                          {row.order ? (
                            <s-stack gap="small-200">
                              <s-text>{row.order.title}</s-text>
                              <s-text color="subdued">
                                ordered {row.order.ordered}, accepted{" "}
                                {row.order.accepted}, at{" "}
                                {money(row.order.unitCost, page.review.currency)}
                                {row.pairedBy ? ` · ${PAIRED_BY[row.pairedBy]}` : ""}
                              </s-text>
                            </s-stack>
                          ) : (
                            <s-badge tone="critical">Not on the order</s-badge>
                          )}
                        </s-table-cell>
                        <s-table-cell>
                          {money(row.invoicedAmount, page.review.currency)} /{" "}
                          {money(row.expectedAmount, page.review.currency)}
                        </s-table-cell>
                        <s-table-cell>
                          {row.flags.length === 0 ? (
                            <s-badge tone="success">Matches</s-badge>
                          ) : (
                            <FlagList
                              flags={row.flags}
                              currency={page.review.currency}
                              editable={editable}
                              failed={decideFailed}
                            />
                          )}
                        </s-table-cell>
                      </s-table-row>
                    );
                  })}
                </s-table-body>
              </s-table>
              {page.review.notInvoiced.length > 0 ? (
                <s-paragraph>
                  On the order but not on this invoice:{" "}
                  {page.review.notInvoiced
                    .map((o) => `${o.title} (ordered ${o.ordered}, accepted ${o.accepted})`)
                    .join("; ")}
                  . Normal when the supplier bills in parts.
                </s-paragraph>
              ) : null}
            </s-stack>
          </s-section>
          {closing ? (
            <Closing
              closing={closing}
              costs={costs}
              approvedOn={invoice.approvedOn}
              currency={page.review.currency}
            />
          ) : null}
        </>
      ) : null}

      <s-section heading={editable ? "Correct the values" : "Values"}>
        <ValuesForm
          header={values.header}
          lines={values.lines}
          errors={saveErrors}
          editable={editable}
        />
      </s-section>
    </s-page>
  );
}

// A missing invoice gets its own message; everything else goes to Shopify's boundary, which
// needs to see the responses the auth helpers throw.
export function ErrorBoundary() {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) {
    return (
      <s-page heading="Invoice not found">
        <s-section>
          <s-paragraph>
            This invoice doesn&apos;t exist or was deleted.{" "}
            <s-link href="/app/invoices">Back to invoices</s-link>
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
