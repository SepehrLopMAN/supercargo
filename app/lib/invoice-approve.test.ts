// Run: node --test app/lib/invoice-approve.test.ts
// Closing an invoice check: approval, the dispute message and link, the accepted cost changes
// and the supplier's email.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  MAILTO_MAX,
  acceptedCostChanges,
  approveInvoice,
  closingView,
  disputeMailto,
  disputeMessage,
  disputedItems,
  supplierEmailFor,
} from "./invoice-approve.ts";
import type { ApprovalSummary, ApproveStore, DisputeInput } from "./invoice-approve.ts";
import { allFlags, reviewInvoice } from "./invoice-review.ts";
import type {
  Review,
  ReviewInvoice,
  ReviewSources,
  StoredDecision,
  StoredLine,
  StoredValues,
} from "./invoice-review.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

// The same synthetic order and invoice as invoice-review.test.ts.
const PO_ID = "gid://shopify/InventoryPurchaseOrder/1";

// The synthetic order of the test guide: 10 jars at 1.20 all accepted, 6 lids at 0.40 with 3 accepted.
function order(status: PurchaseOrder["status"] = "ORDERED"): PurchaseOrder {
  return {
    id: PO_ID,
    name: "#PO1",
    status,
    currency: "EUR",
    supplierName: "Synthetic Glassworks",
    createdAt: "2026-01-05T10:00:00Z",
    orderedAt: status === "DRAFT" ? null : "2026-01-06T09:00:00Z",
    lines: [
      {
        id: "po-line-1",
        title: "Amber Glass Jar",
        variantTitle: "250 ml",
        supplierSku: "GJ-250",
        inventoryItemId: "gid://shopify/InventoryItem/1",
        sku: "JAR-250",
        quantity: 10,
        unitCost: { amount: "1.20", currencyCode: "EUR" },
      },
      {
        id: "po-line-2",
        title: "Metal Lid",
        variantTitle: null,
        supplierSku: null,
        inventoryItemId: "gid://shopify/InventoryItem/2",
        sku: "LID",
        quantity: 6,
        unitCost: { amount: "0.40", currencyCode: "EUR" },
      },
    ],
  };
}

const SHIPMENTS: Shipment[] = [
  {
    id: "s1",
    name: "S1",
    status: "RECEIVED",
    transferId: "t1",
    lines: [
      { id: "sl1", inventoryItemId: "gid://shopify/InventoryItem/1", quantity: 10, accepted: 10, rejected: 0, unreceived: 0 },
      { id: "sl2", inventoryItemId: "gid://shopify/InventoryItem/2", quantity: 3, accepted: 3, rejected: 0, unreceived: 0 },
    ],
  },
];

function sources(overrides: Partial<ReviewSources> = {}): ReviewSources {
  return {
    getOrder: async () => order(),
    listShipments: async () => SHIPMENTS,
    savedSupplierSkus: async () => new Map([["gid://shopify/InventoryItem/2", "LID-63"]]),
    ...overrides,
  };
}

function line(id: string, fields: Partial<StoredLine>): StoredLine {
  return {
    id,
    description: null,
    supplierSku: null,
    quantity: null,
    unitPrice: null,
    lineTotal: null,
    confidence: null,
    ...fields,
  };
}

// Billed 1.25 a jar instead of 1.20, 6 lids with 3 accepted, and labels that are not on the order.
function values(): StoredValues {
  return {
    header: {
      invoiceNo: "SG-1001",
      invoiceDate: "2026-01-10",
      currency: "EUR",
      subtotal: "19.9",
      tax: "0",
      shipping: null,
      total: "19.9",
    },
    lines: [
      line("l1", { description: "Amber jar 250ml", supplierSku: "GJ-250", quantity: "10", unitPrice: "1.25", lineTotal: "12.5" }),
      line("l2", { description: "Lid 63mm", supplierSku: "LID-63", quantity: "6", unitPrice: "0.4", lineTotal: "2.4", confidence: "0.6" }),
      line("l3", { description: "Label roll", supplierSku: "LBL-01", quantity: "1", unitPrice: "5", lineTotal: "5" }),
    ],
  };
}

async function review(
  decisions: StoredDecision[] = [],
  v: StoredValues = values(),
): Promise<Review> {
  const outcome = await reviewInvoice(PO_ID, v, decisions, sources());
  assert.ok(outcome.ok);
  return outcome.review;
}

function flagOf(r: Review, key: string) {
  const flag = allFlags(r).find((f) => f.key === key);
  assert.ok(flag, `no flag ${key}`);
  return flag;
}

function decision(r: Review, key: string, d: string, note: string | null = null): StoredDecision {
  return { flagKey: key, flagValues: flagOf(r, key).values, decision: d, note };
}

function invoiceRow(status: string, decisions: StoredDecision[] = []): ReviewInvoice {
  const v = values();
  return {
    id: "inv-1",
    status,
    purchaseOrderId: PO_ID,
    purchaseOrderName: "#PO1",
    fileName: "SG-1001.pdf",
    storageKey: "k",
    ...v.header,
    lines: v.lines,
    decisions,
  };
}


const KEYS = ["l1:price_differs", "l2:more_than_accepted", "l3:not_on_order"] as const;

/** Accepts the price change, disputes the lids and the label roll. */
async function decided(): Promise<StoredDecision[]> {
  const first = await review();
  return [
    decision(first, "l1:price_differs", "accept"),
    decision(first, "l2:more_than_accepted", "dispute", "3 lids still missing"),
    decision(first, "l3:not_on_order", "dispute", "We did not order labels"),
  ];
}

function approveStore(initial: ReviewInvoice) {
  const approvals: ApprovalSummary[] = [];
  const store: ApproveStore = {
    get: async (id) => (id === initial.id ? initial : null),
    approve: async (_id, summary) => {
      approvals.push(summary);
    },
  };
  return { store, approvals };
}

describe("approveInvoice", () => {
  test("approves when every difference has a decision and records what was decided", async () => {
    const { store, approvals } = approveStore(invoiceRow("reviewed", await decided()));
    const result = await approveInvoice(store, "inv-1", sources());
    const expected: ApprovalSummary = {
      accepted: 1,
      disputed: 2,
      amountInDispute: "6.2",
      currency: "EUR",
      costChanges: [
        {
          item: "Amber Glass Jar · 250 ml",
          sku: "JAR-250",
          inventoryItemId: "gid://shopify/InventoryItem/1",
          from: "1.2",
          to: "1.25",
        },
      ],
    };
    assert.deepEqual(result, { ok: true, summary: expected });
    assert.deepEqual(approvals, [expected]);
  });

  test("approves an invoice with no differences at all", async () => {
    const clean = invoiceRow("read");
    clean.lines = [
      line("l1", { supplierSku: "GJ-250", quantity: "10", unitPrice: "1.2", lineTotal: "12" }),
    ];
    clean.subtotal = "12";
    clean.total = "12";
    const { store, approvals } = approveStore(clean);
    const result = await approveInvoice(store, "inv-1", sources());
    assert.equal(result.ok, true);
    assert.equal(approvals.length, 1);
    assert.deepEqual(approvals[0].costChanges, []);
  });

  test("refuses while a difference is open, using a fresh match rather than the stored status", async () => {
    const some = (await decided()).slice(0, 1);
    const { store, approvals } = approveStore(invoiceRow("reviewed", some));
    const result = await approveInvoice(store, "inv-1", sources());
    assert.deepEqual(result, {
      ok: false,
      error: "Decide on every difference before approving: 2 are still open",
    });
    const one = approveStore(invoiceRow("read", (await decided()).slice(0, 2)));
    assert.deepEqual(await approveInvoice(one.store, "inv-1", sources()), {
      ok: false,
      error: "Decide on the last difference before approving",
    });
    assert.deepEqual([...approvals, ...one.approvals], []);
  });

  test("a decision made on numbers that changed since no longer counts", async () => {
    const stale = (await decided()).map((d) =>
      d.flagKey === "l1:price_differs" ? { ...d, flagValues: "{}" } : d,
    );
    const { store, approvals } = approveStore(invoiceRow("reviewed", stale));
    const result = await approveInvoice(store, "inv-1", sources());
    assert.equal(result.ok, false);
    assert.deepEqual(approvals, []);
  });

  test("refuses an unread, approved or missing invoice and a deleted order", async () => {
    for (const status of ["uploaded", "approved"]) {
      const { store, approvals } = approveStore(invoiceRow(status, await decided()));
      assert.equal((await approveInvoice(store, "inv-1", sources())).ok, false);
      assert.deepEqual(approvals, []);
    }
    const { store, approvals } = approveStore(invoiceRow("reviewed", await decided()));
    assert.equal((await approveInvoice(store, "nope", sources())).ok, false);
    const gone = await approveInvoice(store, "inv-1", sources({ getOrder: async () => null }));
    assert.deepEqual(gone, { ok: false, error: "The purchase order no longer exists in Shopify" });
    assert.deepEqual(approvals, []);
  });
});

describe("acceptedCostChanges", () => {
  test("lists only accepted price changes on order lines", async () => {
    const decisions = await decided();
    assert.equal(acceptedCostChanges(await review(decisions)).length, 1);
    const disputed = decisions.map((d) =>
      d.flagKey === "l1:price_differs" ? { ...d, decision: "dispute", note: "Agreed 1.20" } : d,
    );
    assert.deepEqual(acceptedCostChanges(await review(disputed)), []);
    assert.deepEqual(acceptedCostChanges(await review()), []);
  });
});

async function disputeInput(decisions?: StoredDecision[]): Promise<DisputeInput> {
  const v = values();
  return {
    invoiceNo: v.header.invoiceNo,
    invoiceDate: v.header.invoiceDate,
    purchaseOrderName: "#PO1",
    lines: v.lines,
    review: await review(decisions ?? (await decided())),
  };
}

describe("disputeMessage", () => {
  test("lists each disputed difference with its numbers, note and amount", async () => {
    const input = await disputeInput();
    assert.deepEqual(
      disputedItems(input).map((i) => i.about),
      ["Metal Lid (SKU LID)", "Label roll (your SKU LBL-01)"],
    );
    const message = disputeMessage(input);
    assert.ok(message);
    assert.equal(message.subject, "Invoice SG-1001 for purchase order #PO1: disputed lines");
    assert.equal(
      message.body,
      [
        "Hello,",
        "",
        "We checked invoice SG-1001 dated 2026-01-10 against our purchase order #PO1 and found the following:",
        "",
        "1. Metal Lid (SKU LID): Billed for 6, 3 accepted. Overbilled: 1.20 EUR.",
        "   3 lids still missing",
        "2. Label roll (your SKU LBL-01): Billed 5, but not on the order (or not recognised). Overbilled: 5.00 EUR.",
        "   We did not order labels",
        "",
        "Amount in dispute: 6.20 EUR",
        "",
        "Please send a corrected invoice or a credit note.",
        "",
        "Thank you",
      ].join("\n"),
    );
  });

  test("is null when nothing was disputed, and names the invoice plainly without a number", async () => {
    const first = await review();
    const accepted = KEYS.map((k) => decision(first, k, "accept"));
    assert.equal(disputeMessage(await disputeInput(accepted)), null);
    const input = { ...(await disputeInput()), invoiceNo: null, invoiceDate: null };
    const message = disputeMessage(input);
    assert.ok(message);
    assert.match(message.body, /We checked your invoice against/);
    assert.equal(message.subject, "Invoice for purchase order #PO1: disputed lines");
  });

  test("an invoice-wide difference is listed as the whole invoice", async () => {
    const v = values();
    v.header.subtotal = "30";
    const first = await review([], v);
    const all = allFlags(first).map((f) =>
      decision(first, f.key, f.key.startsWith("invoice:") ? "dispute" : "accept", "Check the sum"),
    );
    const items = disputedItems({ ...(await disputeInput()), review: await review(all, v) });
    // Lines add up to 19.9 against a subtotal of 30 (overbilled 10.1); the total of 19.9 is
    // then below subtotal, tax and shipping, which has no overbilled amount.
    assert.deepEqual(
      items.map((i) => [i.about, i.amount]),
      [["The whole invoice", "10.1"], ["The whole invoice", null]],
    );
  });
});

describe("disputeMailto", () => {
  const message = { subject: "Invoice 1: disputed lines", body: "Line 1 & 2\nTotal: 5 EUR" };

  test("puts the supplier's email, subject and body in the link, encoded", () => {
    assert.deepEqual(disputeMailto("orders@example.com", message), {
      href: "mailto:orders@example.com?subject=Invoice%201%3A%20disputed%20lines&body=Line%201%20%26%202%0ATotal%3A%205%20EUR",
      bodyIncluded: true,
    });
  });

  test("leaves the address empty when unknown or unsafe in a link", () => {
    assert.match(disputeMailto(null, message).href, /^mailto:\?subject=/);
    assert.match(disputeMailto("a@b.com?cc=x@y.com", message).href, /^mailto:\?subject=/);
  });

  test("drops the body when the link would be too long", () => {
    const long = { ...message, body: "x".repeat(MAILTO_MAX) };
    const result = disputeMailto("orders@example.com", long);
    assert.equal(result.bodyIncluded, false);
    assert.ok(!result.href.includes("body="));
  });
});

describe("supplierEmailFor", () => {
  const suppliers = [
    { name: "Synthetic Glassworks Ltd.", email: "orders@example.com", aliases: [] },
    { name: "Northwind Paper", email: null, aliases: [{ name: "NW Paper Co" }] },
    { name: "Bay Labels", email: "bay@example.com", aliases: [{ name: "Labels by the Bay" }] },
  ];

  test("matches the order's supplier on the name or another spelling", () => {
    assert.equal(supplierEmailFor("Synthetic Glassworks", suppliers), "orders@example.com");
    assert.equal(supplierEmailFor("labels by the bay", suppliers), "bay@example.com");
    assert.equal(supplierEmailFor("NW Paper Co", suppliers), null);
    assert.equal(supplierEmailFor("Unknown", suppliers), null);
    assert.equal(supplierEmailFor(null, suppliers), null);
  });
});

describe("closingView", () => {
  test("brings together the open count, the costs to update and the dispute link", async () => {
    const view = closingView(await disputeInput(), "orders@example.com");
    assert.equal(view.openFlags, 0);
    assert.equal(view.costChanges.length, 1);
    assert.ok(view.dispute);
    assert.equal(view.dispute.emailKnown, true);
    assert.equal(view.dispute.bodyIncluded, true);
    assert.match(view.dispute.mailto, /^mailto:orders@example\.com\?subject=Invoice%20SG-1001/);
  });

  test("without an email the link has no address; without disputes there is no message", async () => {
    assert.equal(closingView(await disputeInput(), null).dispute?.emailKnown, false);
    const open = closingView(await disputeInput([]), "orders@example.com");
    assert.equal(open.openFlags, 3);
    assert.equal(open.dispute, null);
    assert.deepEqual(open.costChanges, []);
  });
});
