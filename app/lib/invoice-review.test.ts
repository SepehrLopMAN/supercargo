// Run: node --test app/lib/invoice-review.test.ts
// The review screen's logic: reader output to values, the correction form, flags in words with
// their amounts, decisions, the summary and the status.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { emptyHeader, emptyLine } from "./invoice-reader/types.ts";
import type { ReadResult } from "./invoice-reader/types.ts";
import {
  allFlags,
  decideOnFlag,
  isUnsure,
  loadReviewPage,
  parseDecisionForm,
  parseValuesForm,
  refreshStatus,
  reviewInvoice,
  statusAfterReview,
  valuesFromReading,
} from "./invoice-review.ts";
import type {
  Review,
  ReviewInvoice,
  ReviewSources,
  ReviewStore,
  StoredDecision,
  StoredLine,
  StoredValues,
} from "./invoice-review.ts";
import { ShopifyApiError } from "./shopify/client.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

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

describe("valuesFromReading", () => {
  test("maps the header and gives each line the confidence of its weakest read value", () => {
    const header = emptyHeader();
    header.values.invoiceNumber = "INV-7";
    header.values.total = "12.5";
    const a = emptyLine();
    a.values.description = "Jar";
    a.confidence.description = 95;
    a.values.quantity = "10";
    a.confidence.quantity = 62;
    const b = emptyLine();
    b.values.quantity = "1";
    b.confidence.quantity = 100;
    const result: ReadResult = { method: "ocr", header, lines: [a, b], columns: null, warnings: [] };
    const v = valuesFromReading(result);
    assert.equal(v.header.invoiceNo, "INV-7");
    assert.equal(v.header.total, "12.5");
    assert.equal(v.header.subtotal, null);
    assert.deepEqual(v.lines.map((l) => [l.id, l.confidence]), [[null, "0.62"], [null, "1"]]);
    assert.equal(isUnsure(v.lines[0]), true);
    assert.equal(isUnsure(v.lines[1]), false);
  });

  test("a line typed by the merchant is never marked unsure", () => {
    assert.equal(isUnsure({ confidence: null }), false);
    assert.equal(isUnsure({ confidence: "0.8" }), false);
    assert.equal(isUnsure({ confidence: "0.79" }), true);
  });
});

function form(entries: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.append(k, v);
  return f;
}

const STORED = values().lines;

function lineEntries(i: number, l: Partial<StoredLine> & { id: string }): Record<string, string> {
  return {
    [`line.${i}.id`]: l.id,
    [`line.${i}.description`]: l.description ?? "",
    [`line.${i}.supplierSku`]: l.supplierSku ?? "",
    [`line.${i}.quantity`]: l.quantity ?? "",
    [`line.${i}.unitPrice`]: l.unitPrice ?? "",
    [`line.${i}.lineTotal`]: l.lineTotal ?? "",
  };
}

describe("parseValuesForm", () => {
  test("normalises amounts, keeps confidence of unchanged lines and drops it from changed ones", () => {
    const result = parseValuesForm(
      form({
        "header.invoiceNo": " SG-1001 ",
        "header.invoiceDate": "2026-01-10",
        "header.currency": "eur",
        "header.subtotal": "1,234.50",
        "header.total": "1234.50",
        ...lineEntries(0, { ...STORED[1] }),
        ...lineEntries(1, { ...STORED[0], quantity: "9" }),
        ...lineEntries(2, { id: "" }),
      }),
      [...STORED.slice(0, 2).map((l) => ({ ...l, confidence: "0.6" }))],
    );
    assert.ok(result.ok);
    assert.equal(result.values.header.invoiceNo, "SG-1001");
    assert.equal(result.values.header.currency, "EUR");
    assert.equal(result.values.header.subtotal, "1234.5");
    assert.equal(result.values.header.tax, null);
    // Reordered by the form; the blank row adds nothing.
    assert.deepEqual(
      result.values.lines.map((l) => [l.id, l.quantity, l.confidence]),
      [["l2", "6", "0.6"], ["l1", "9", null]],
    );
  });

  test("adds the blank row when something was typed and drops removed lines", () => {
    const result = parseValuesForm(
      form({
        ...lineEntries(0, STORED[0]),
        "line.0.remove": "on",
        ...lineEntries(1, { id: "", description: "Freight", lineTotal: "-2.00" }),
      }),
      STORED,
    );
    assert.ok(result.ok);
    assert.deepEqual(result.values.lines, [
      { id: null, confidence: null, description: "Freight", supplierSku: null, quantity: null, unitPrice: null, lineTotal: "-2" },
    ]);
  });

  test("names every field that is not valid", () => {
    const result = parseValuesForm(
      form({
        "header.invoiceDate": "2026-02-30",
        "header.currency": "EURO",
        "header.total": "-5",
        "header.tax": "abc",
        ...lineEntries(0, { ...STORED[0], quantity: "-1", unitPrice: "1.2.3" }),
      }),
      STORED,
    );
    assert.ok(!result.ok);
    assert.deepEqual(Object.keys(result.errors).sort(), [
      "header.currency",
      "header.invoiceDate",
      "header.tax",
      "header.total",
      "line.0.quantity",
      "line.0.unitPrice",
    ]);
  });

  test("rejects a line ID that is not one of the invoice's lines, or one used twice", () => {
    const unknown = parseValuesForm(form(lineEntries(0, { id: "other-shop-line" })), STORED);
    assert.ok(!unknown.ok);
    assert.match(unknown.errors.form, /changed/);
    const twice = parseValuesForm(
      form({ ...lineEntries(0, STORED[0]), ...lineEntries(1, STORED[0]) }),
      STORED,
    );
    assert.ok(!twice.ok);
  });
});

describe("reviewInvoice", () => {
  test("shows each difference in words with the amount at stake", async () => {
    const r = await review();
    assert.equal(r.currency, "EUR");
    assert.deepEqual(
      r.rows.map((row) => [row.lineId, row.order?.title ?? null, row.pairedBy]),
      [["l1", "Amber Glass Jar · 250 ml", "supplier_sku"], ["l2", "Metal Lid", "supplier_sku"], ["l3", null, null]],
    );
    assert.deepEqual(
      allFlags(r).map((f) => [f.key, f.text, f.amount]),
      [
        ["l1:price_differs", "Billed at 1.25 each, ordered at 1.2 (difference 0.05)", "0.5"],
        ["l2:more_than_accepted", "Billed for 6, 3 accepted", "1.2"],
        ["l3:not_on_order", "Billed 5, but not on the order (or not recognised)", "5"],
      ],
    );
    assert.equal(r.openFlags, 3);
    assert.equal(r.amountInDispute, "0");
    assert.equal(r.orderTotal, "14.4");
    assert.equal(r.acceptedTotal, "13.2");
    assert.deepEqual(r.notInvoiced, []);
  });

  test("counts decisions; the amount in dispute adds the disputed amounts", async () => {
    const first = await review();
    const r = await review([
      decision(first, "l1:price_differs", "accept"),
      decision(first, "l2:more_than_accepted", "dispute", "3 lids still missing"),
      decision(first, "l3:not_on_order", "dispute", "Not ordered"),
    ]);
    assert.equal(r.openFlags, 0);
    assert.equal(r.disputedFlags, 2);
    assert.equal(r.amountInDispute, "6.2");
    assert.deepEqual(flagOf(r, "l2:more_than_accepted").decision, {
      decision: "dispute",
      note: "3 lids still missing",
    });
  });

  test("a decision taken on other numbers no longer counts", async () => {
    const first = await review();
    const decided = [decision(first, "l2:more_than_accepted", "accept")];
    const v = values();
    v.lines[1].quantity = "5";
    v.lines[1].lineTotal = "2";
    const r = await review(decided, v);
    assert.equal(flagOf(r, "l2:more_than_accepted").text, "Billed for 5, 3 accepted");
    assert.equal(flagOf(r, "l2:more_than_accepted").decision, null);
  });

  test("overlapping differences on one line count once, at the largest amount", async () => {
    const v = values();
    // 8 lids billed at 0.50: more than ordered, more than accepted and dearer.
    v.lines[1] = line("l2", { supplierSku: "LID-63", quantity: "8", unitPrice: "0.5", lineTotal: "4" });
    v.header.subtotal = "21.5";
    v.header.total = "21.5";
    const first = await review([], v);
    const keys = first.rows[1].flags.map((f) => [f.key, f.amount]);
    assert.deepEqual(keys, [
      ["l2:price_differs", "0.8"],
      ["l2:more_than_ordered", "1"],
      ["l2:more_than_accepted", "2.5"],
    ]);
    const r = await review(
      first.rows[1].flags.map((f) => decision(first, f.key, "dispute", "Wrong")),
      v,
    );
    assert.equal(r.amountInDispute, "2.5");
  });

  test("flags about the whole invoice carry their own amounts", async () => {
    const v = values();
    v.header.subtotal = "20.9";
    v.header.total = "21.9";
    v.header.currency = "USD";
    const r = await review([], v);
    assert.deepEqual(
      r.invoiceFlags.map((f) => [f.key, f.text, f.amount]),
      [
        ["invoice:currency_differs", "The invoice is in USD, the order in EUR", null],
        ["invoice:lines_do_not_add_up", "The lines add up to 19.9, the subtotal says 20.9", "1"],
        ["invoice:total_does_not_add_up", "Subtotal, tax and shipping add up to 20.9, the total says 21.9", "1"],
      ],
    );
  });

  test("lists order lines the invoice does not bill and reports a deleted order", async () => {
    const v = values();
    v.lines = [v.lines[0]];
    v.header.subtotal = "12.5";
    v.header.total = "12.5";
    const r = await review([], v);
    assert.deepEqual(r.notInvoiced, [{ title: "Metal Lid", ordered: 6, accepted: 3 }]);
    const missing = await reviewInvoice(PO_ID, v, [], sources({ getOrder: async () => null }));
    assert.deepEqual(missing, { ok: false, reason: "order_missing" });
  });

  test("a draft order is not asked for shipments", async () => {
    let asked = false;
    const outcome = await reviewInvoice(PO_ID, values(), [], sources({
      getOrder: async () => order("DRAFT"),
      listShipments: async () => {
        asked = true;
        return [];
      },
    }));
    assert.ok(outcome.ok);
    assert.equal(asked, false);
    assert.ok(outcome.review.invoiceFlags.some((f) => f.key === "invoice:order_is_draft"));
  });
});

describe("parseDecisionForm and statusAfterReview", () => {
  test("a dispute needs a note; accept does not", () => {
    assert.deepEqual(parseDecisionForm(form({ flagKey: "l1:price_differs", decision: "accept", note: " " })), {
      ok: true,
      flagKey: "l1:price_differs",
      decision: "accept",
      note: null,
    });
    assert.equal(parseDecisionForm(form({ flagKey: "l1:x", decision: "dispute" })).ok, false);
    assert.equal(parseDecisionForm(form({ flagKey: "l1:x", decision: "ignore" })).ok, false);
    assert.equal(parseDecisionForm(form({ decision: "accept" })).ok, false);
    assert.equal(
      parseDecisionForm(form({ flagKey: "l1:x", decision: "dispute", note: "x".repeat(1001) })).ok,
      false,
    );
  });

  test("an invoice is reviewed once nothing is open", () => {
    assert.equal(statusAfterReview("read", 0), "reviewed");
    assert.equal(statusAfterReview("reviewed", 1), "read");
    assert.equal(statusAfterReview("read", 2), "read");
    assert.equal(statusAfterReview("approved", 0), "approved");
    assert.equal(statusAfterReview("uploaded", 0), "uploaded");
  });
});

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

function memoryStore(initial: ReviewInvoice) {
  let invoice = initial;
  const calls: string[] = [];
  const store: ReviewStore = {
    get: async (id) => (id === invoice.id ? invoice : null),
    setStatus: async (_id, status) => {
      calls.push(`status:${status}`);
      invoice = { ...invoice, status };
    },
    decide: async (_id, input) => {
      calls.push(`decide:${input.flagKey}:${input.decision}`);
      invoice = {
        ...invoice,
        decisions: [
          ...invoice.decisions.filter((d) => d.flagKey !== input.flagKey),
          { flagKey: input.flagKey, flagValues: input.flagValues, decision: input.decision, note: input.note },
        ],
      };
    },
  };
  return { store, calls, current: () => invoice };
}

describe("decideOnFlag", () => {
  test("records the decision on the flag's current numbers and marks the invoice reviewed when none is open", async () => {
    const { store, calls, current } = memoryStore(invoiceRow("read"));
    for (const [key, d, note] of [
      ["l1:price_differs", "accept", ""],
      ["l2:more_than_accepted", "dispute", "3 lids missing"],
      ["l3:not_on_order", "dispute", "Not ordered"],
    ]) {
      const result = await decideOnFlag(store, "inv-1", form({ flagKey: key, decision: d, note }), sources());
      assert.deepEqual(result, { ok: true });
    }
    assert.deepEqual(calls, [
      "decide:l1:price_differs:accept",
      "decide:l2:more_than_accepted:dispute",
      "decide:l3:not_on_order:dispute",
      "status:reviewed",
    ]);
    const lid = current().decisions.find((d) => d.flagKey === "l2:more_than_accepted");
    assert.equal(lid?.flagValues, JSON.stringify({ kind: "more_than_accepted", invoiced: "6", accepted: 3 }));
  });

  test("refuses a flag the match does not show, an unread invoice and an approved one", async () => {
    const { store, calls } = memoryStore(invoiceRow("read"));
    const gone = await decideOnFlag(store, "inv-1", form({ flagKey: "l1:more_than_ordered", decision: "accept" }), sources());
    assert.equal(gone.ok, false);
    for (const status of ["uploaded", "approved"]) {
      const other = memoryStore(invoiceRow(status));
      const r = await decideOnFlag(other.store, "inv-1", form({ flagKey: "l1:price_differs", decision: "accept" }), sources());
      assert.equal(r.ok, false);
      assert.deepEqual(other.calls, []);
    }
    const missing = await decideOnFlag(store, "nope", form({ flagKey: "l1:price_differs", decision: "accept" }), sources());
    assert.equal(missing.ok, false);
    assert.deepEqual(calls, []);
  });

  test("refreshStatus reopens a reviewed invoice when a difference is open again, and leaves it when Shopify fails", async () => {
    const { store, calls } = memoryStore(invoiceRow("reviewed"));
    await refreshStatus(store, "inv-1", sources({ getOrder: async () => { throw new ShopifyApiError("down"); } }));
    assert.deepEqual(calls, []);
    await refreshStatus(store, "inv-1", sources());
    assert.deepEqual(calls, ["status:read"]);
  });
});

describe("loadReviewPage", () => {
  test("an uploaded invoice has nothing to compare yet and reads nothing from Shopify", async () => {
    const page = await loadReviewPage(invoiceRow("uploaded"), sources({
      getOrder: async () => assert.fail("no Shopify read"),
    }));
    assert.equal(page.state, "unread");
  });

  test("ready with the review, missing order, or a Shopify problem", async () => {
    const ready = await loadReviewPage(invoiceRow("read"), sources());
    assert.equal(ready.state, "ready");
    if (ready.state === "ready") {
      assert.equal(ready.supplierName, "Synthetic Glassworks");
      assert.equal(ready.review.openFlags, 3);
    }
    const missing = await loadReviewPage(invoiceRow("read"), sources({ getOrder: async () => null }));
    assert.equal(missing.state, "order_missing");
    const reported: string[] = [];
    const problem = await loadReviewPage(invoiceRow("read"), {
      ...sources({ getOrder: async () => { throw new ShopifyApiError("boom"); } }),
      reportFailure: (what) => reported.push(what),
    });
    assert.deepEqual(problem.state === "problem" ? problem.problem : null, "shopify");
    assert.equal(reported.length, 1);
  });
});
