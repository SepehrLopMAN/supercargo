// Run: node --test app/lib/invoice-match.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  descriptionWords,
  matchInvoice,
  normaliseSku,
} from "./invoice-match.ts";
import type { InvoiceInput, InvoiceLineInput, MatchResult } from "./invoice-match.ts";
import type { LineReceiving, OrderReceiving } from "./receiving.ts";
import type { PurchaseOrder, PurchaseOrderLine } from "./shopify/purchase-orders.ts";

interface OrderLineSpec {
  title: string;
  variant?: string | null;
  sku?: string | null;
  supplierSku?: string | null;
  ordered: number;
  accepted?: number;
  cost?: string | null;
}

function order(
  specs: OrderLineSpec[],
  { currency = "USD", status = "ORDERED" as PurchaseOrder["status"] } = {},
): { order: PurchaseOrder; receiving: OrderReceiving } {
  const lines: PurchaseOrderLine[] = specs.map((s, i) => ({
    id: `po-line-${i + 1}`,
    title: s.title,
    variantTitle: s.variant ?? null,
    supplierSku: s.supplierSku ?? null,
    inventoryItemId: `gid://shopify/InventoryItem/${i + 1}`,
    sku: s.sku ?? null,
    quantity: s.ordered,
    unitCost: s.cost === null ? null : { amount: s.cost ?? "2.50", currencyCode: currency },
  }));
  const receivingLines: LineReceiving[] = lines.map((line, i) => {
    const accepted = specs[i].accepted ?? specs[i].ordered;
    return {
      line,
      ordered: line.quantity,
      accepted,
      rejected: 0,
      inTransit: 0,
      notShipped: Math.max(line.quantity - accepted, 0),
      overReceived: Math.max(accepted - line.quantity, 0),
      status: accepted >= line.quantity ? "received" : accepted > 0 ? "partial" : "none",
      matchable: true,
    };
  });
  return {
    order: {
      id: "gid://shopify/InventoryPurchaseOrder/1",
      name: "#PO1",
      status,
      currency,
      supplierName: "Acme Trading",
      createdAt: "2026-01-05T10:00:00Z",
      orderedAt: status === "DRAFT" ? null : "2026-01-06T09:00:00Z",
      lines,
    },
    receiving: {
      status: status === "DRAFT" ? "draft" : "received",
      lines: receivingLines,
      unexpected: [],
      totals: { ordered: 0, accepted: 0, rejected: 0, inTransit: 0 },
    },
  };
}

let lineNumber = 0;
function inv(fields: Partial<InvoiceLineInput>): InvoiceLineInput {
  lineNumber += 1;
  return {
    id: fields.id ?? `inv-line-${lineNumber}`,
    description: null,
    supplierSku: null,
    quantity: null,
    unitPrice: null,
    lineTotal: null,
    ...fields,
  };
}

function invoice(lines: InvoiceLineInput[], fields: Partial<InvoiceInput> = {}): InvoiceInput {
  return { currency: "USD", lines, subtotal: null, tax: null, shipping: null, total: null, ...fields };
}

/** [invoice line id, order line id, paired by] for each match. */
const pairs = (r: MatchResult) =>
  r.matched.map((m) => [m.invoiceLine.id, m.orderLine.line.id, m.pairedBy]);
const kinds = (r: MatchResult, invoiceLineId: string) =>
  r.matched.find((m) => m.invoiceLine.id === invoiceLineId)?.flags.map((f) => f.kind);

describe("normalising", () => {
  test("SKUs ignore case, spaces, dashes, dots, slashes and underscores", () => {
    assert.equal(normaliseSku(" AC-1 "), "ac1");
    assert.equal(normaliseSku("ac 1"), "ac1");
    assert.equal(normaliseSku("A.C/1_"), "ac1");
    assert.equal(normaliseSku(null), "");
  });

  test("descriptions become words without accents or punctuation", () => {
    assert.deepEqual(descriptionWords("Glass Jar – 250ml!"), ["glass", "jar", "250ml"]);
    assert.deepEqual(descriptionWords("Çınar Tekstil Towel"), ["cinar", "tekstil", "towel"]);
    assert.deepEqual(descriptionWords(null), []);
  });
});

describe("pairing", () => {
  test("by the supplier SKU on the order line, then the item's own SKU", () => {
    const { order: o, receiving } = order([
      { title: "Packing Tape", supplierSku: "KS-TAPE", sku: "SMP-TAPE", ordered: 10 },
      { title: "Jute Twine Roll", sku: "SMP-TWINE", ordered: 6 },
    ]);
    const r = matchInvoice(
      invoice([
        inv({ id: "a", supplierSku: "smp twine", quantity: "6", unitPrice: "2.50" }),
        inv({ id: "b", supplierSku: "ks-tape", quantity: "10", unitPrice: "2.50" }),
      ]),
      o,
      receiving,
    );
    assert.deepEqual(pairs(r), [
      ["a", "po-line-2", "sku"],
      ["b", "po-line-1", "supplier_sku"],
    ]);
    assert.deepEqual(r.notOnOrder, []);
    assert.deepEqual(r.notInvoiced, []);
  });

  test("uses the supplier SKU the merchant saved for the item", () => {
    const { order: o, receiving } = order([{ title: "Packing Tape", ordered: 10 }]);
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "ACME-77", quantity: "10", unitPrice: "2.50" })]),
      o,
      receiving,
      { savedSupplierSkus: new Map([["gid://shopify/InventoryItem/1", "acme 77"]]) },
    );
    assert.deepEqual(pairs(r), [["a", "po-line-1", "supplier_sku"]]);
  });

  test("by description when no SKU fits, if exactly one item fits", () => {
    const { order: o, receiving } = order([
      { title: "Glass Jar", variant: "250 ml", ordered: 12 },
      { title: "Glass Jar", variant: "500 ml", ordered: 12 },
      { title: "Cork Lid", variant: "70 mm", ordered: 12 },
    ]);
    const r = matchInvoice(
      invoice([
        inv({ id: "a", description: "GLASS JAR 500 ML clear", quantity: "12", unitPrice: "2.50" }),
        inv({ id: "b", description: "Glass jar", quantity: "12", unitPrice: "2.50" }),
        inv({ id: "c", description: "Cork lid, 70 mm", quantity: "12", unitPrice: "2.50" }),
      ]),
      o,
      receiving,
    );
    // "Glass jar" alone fits both jars, so it stays unpaired rather than guessed.
    assert.deepEqual(pairs(r), [
      ["a", "po-line-2", "description"],
      ["c", "po-line-3", "description"],
    ]);
    assert.deepEqual(r.notOnOrder.map((n) => n.invoiceLine.id), ["b"]);
    assert.deepEqual(r.notInvoiced.map((l) => l.line.id), ["po-line-1"]);
  });

  test("never pairs two invoice lines with one order line", () => {
    const { order: o, receiving } = order([{ title: "Packing Tape", sku: "TAPE", ordered: 10 }]);
    const bySku = matchInvoice(
      invoice([
        inv({ id: "a", supplierSku: "TAPE", quantity: "5", unitPrice: "2.50" }),
        inv({ id: "b", supplierSku: "TAPE", quantity: "5", unitPrice: "2.50" }),
      ]),
      o,
      receiving,
    );
    assert.deepEqual(pairs(bySku), []);
    assert.equal(bySku.notOnOrder.length, 2);

    const byDescription = matchInvoice(
      invoice([
        inv({ id: "a", description: "Packing tape", quantity: "5", unitPrice: "2.50" }),
        inv({ id: "b", description: "Packing tape brown", quantity: "5", unitPrice: "2.50" }),
      ]),
      o,
      receiving,
    );
    assert.deepEqual(pairs(byDescription), []);
  });

  test("skips a SKU step when two order lines share the code", () => {
    const { order: o, receiving } = order([
      { title: "Mug", variant: "Blue", supplierSku: "MUG", ordered: 4 },
      { title: "Mug", variant: "Red", supplierSku: "MUG", ordered: 4 },
    ]);
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "MUG", description: "Mug red", quantity: "4", unitPrice: "2.50" })]),
      o,
      receiving,
    );
    assert.deepEqual(pairs(r), [["a", "po-line-2", "description"]]);
  });
});

describe("line flags", () => {
  test("a clean line has none and bills what was expected", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10, cost: "1.20" }]);
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "T", quantity: "10", unitPrice: "1.2", lineTotal: "12.00" })], {
        subtotal: "12.00",
        tax: "2.40",
        shipping: "5",
        total: "19.40",
      }),
      o,
      receiving,
    );
    assert.deepEqual(kinds(r, "a"), []);
    assert.equal(r.matched[0].invoicedAmount, "12");
    assert.equal(r.matched[0].expectedAmount, "12");
    assert.deepEqual(r.flags, []);
  });

  test("price differs beyond half a cent", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10, cost: "2.50" }]);
    const r = matchInvoice(
      invoice([
        inv({ id: "a", supplierSku: "T", quantity: "10", unitPrice: "2.70" }),
      ]),
      o,
      receiving,
    );
    assert.deepEqual(r.matched[0].flags, [
      { kind: "price_differs", invoiced: "2.7", ordered: "2.5", difference: "0.2" },
    ]);
    const within = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "T", quantity: "10", unitPrice: "2.504" })]),
      o,
      receiving,
    );
    assert.deepEqual(within.matched[0].flags, []);
  });

  test("works out the unit price from the line total when only that is printed", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 3, cost: "2.55" }]);
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "T", quantity: "3", lineTotal: "7.65" })]),
      o,
      receiving,
    );
    assert.deepEqual(r.matched[0].flags, []);
    assert.equal(r.matched[0].invoicedAmount, "7.65");
  });

  test("tolerance follows the currency: whole yen, three-decimal dinar", () => {
    const yen = order([{ title: "Tape", sku: "T", ordered: 1, cost: "1200" }], { currency: "JPY" });
    const r1 = matchInvoice(
      invoice([inv({ supplierSku: "T", quantity: "1", unitPrice: "1200.4" })], { currency: "JPY" }),
      yen.order,
      yen.receiving,
    );
    assert.deepEqual(r1.matched[0].flags, []);
    assert.equal(r1.tolerance, "0.5");
    const r2 = matchInvoice(
      invoice([inv({ supplierSku: "T", quantity: "1", unitPrice: "1201" })], { currency: "JPY" }),
      yen.order,
      yen.receiving,
    );
    assert.equal(r2.matched[0].flags[0].kind, "price_differs");

    const kwd = order([{ title: "Tape", sku: "T", ordered: 1, cost: "1.250" }], { currency: "KWD" });
    const r3 = matchInvoice(
      invoice([inv({ supplierSku: "T", quantity: "1", unitPrice: "1.251" })], { currency: "KWD" }),
      kwd.order,
      kwd.receiving,
    );
    assert.equal(r3.matched[0].flags[0].kind, "price_differs");
  });

  test("billed for more than arrived, on a partly received order", () => {
    const { order: o, receiving } = order([
      { title: "Jute Twine Roll", sku: "TW", ordered: 6, accepted: 3 },
    ]);
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "TW", quantity: "6", unitPrice: "2.50" })]),
      o,
      receiving,
    );
    assert.deepEqual(r.matched[0].flags, [{ kind: "more_than_accepted", invoiced: "6", accepted: 3 }]);
    assert.equal(r.matched[0].invoicedAmount, "15");
    assert.equal(r.matched[0].expectedAmount, "7.5");
  });

  test("billed for more than was ordered", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10 }]);
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "T", quantity: "12", unitPrice: "2.50" })]),
      o,
      receiving,
    );
    assert.deepEqual(kinds(r, "a"), ["more_than_ordered", "more_than_accepted"]);
  });

  test("billed for fewer than were accepted", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10 }]);
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "T", quantity: "4", unitPrice: "2.50" })]),
      o,
      receiving,
    );
    assert.deepEqual(r.matched[0].flags, [{ kind: "less_than_accepted", invoiced: "4", accepted: 10 }]);
  });

  test("a draft order has nothing accepted to compare with", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10, accepted: 0 }], {
      status: "DRAFT",
    });
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "T", quantity: "10", unitPrice: "2.50" })]),
      o,
      receiving,
    );
    assert.deepEqual(kinds(r, "a"), []);
    assert.deepEqual(r.flags, [{ kind: "order_is_draft" }]);
  });

  test("a line total that is not quantity × price", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10 }]);
    const r = matchInvoice(
      invoice([inv({ id: "a", supplierSku: "T", quantity: "10", unitPrice: "2.50", lineTotal: "26.00" })]),
      o,
      receiving,
    );
    assert.deepEqual(r.matched[0].flags, [{ kind: "line_total_wrong", stated: "26", calculated: "25" }]);
    assert.equal(r.matched[0].invoicedAmount, "26");
  });

  test("missing values and a missing order cost are reported, not guessed", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10, cost: null }]);
    const r = matchInvoice(invoice([inv({ id: "a", supplierSku: "T" })]), o, receiving);
    assert.deepEqual(kinds(r, "a"), ["missing_value", "missing_value", "no_order_cost"]);
    assert.equal(r.matched[0].invoicedAmount, null);
    assert.equal(r.matched[0].expectedAmount, null);
  });
});

describe("invoice flags", () => {
  test("currency differs from the order's", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 1 }], { currency: "GBP" });
    const r = matchInvoice(
      invoice([inv({ supplierSku: "T", quantity: "1", unitPrice: "2.50" })], { currency: "eur" }),
      o,
      receiving,
    );
    assert.deepEqual(r.flags, [{ kind: "currency_differs", invoice: "EUR", order: "GBP" }]);
  });

  test("an invoice without a currency is read in the order's", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 1, cost: "100" }], {
      currency: "JPY",
    });
    const r = matchInvoice(
      invoice([inv({ supplierSku: "T", quantity: "1", unitPrice: "100" })], { currency: null }),
      o,
      receiving,
    );
    assert.deepEqual(r.flags, []);
    assert.equal(r.tolerance, "0.5");
  });

  test("a blank currency counts as none", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 1, cost: "100" }], {
      currency: "JPY",
    });
    const r = matchInvoice(
      invoice([inv({ supplierSku: "T", quantity: "1", unitPrice: "100" })], { currency: " " }),
      o,
      receiving,
    );
    assert.deepEqual(r.flags, []);
    assert.equal(r.tolerance, "0.5");
  });

  test("zero amounts are \"0\", so the result can be serialised", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 5, accepted: 0 }]);
    const r = matchInvoice(
      invoice([
        inv({ supplierSku: "T", quantity: "5", unitPrice: "0", lineTotal: "0" }),
        inv({ description: "Free sample", quantity: "1", unitPrice: "0" }),
      ]),
      o,
      receiving,
    );
    assert.equal(r.matched[0].invoicedAmount, "0");
    assert.equal(r.matched[0].expectedAmount, "0");
    assert.equal(r.notOnOrder[0].invoicedAmount, "0");
    assert.doesNotThrow(() => JSON.stringify(r));
  });

  test("lines that don't add up to the subtotal, counting lines not on the order", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10 }]);
    const r = matchInvoice(
      invoice(
        [
          inv({ supplierSku: "T", quantity: "10", unitPrice: "2.50" }),
          inv({ description: "Pallet charge", lineTotal: "15.00" }),
        ],
        { subtotal: "45.00" },
      ),
      o,
      receiving,
    );
    assert.deepEqual(r.flags, [{ kind: "lines_do_not_add_up", stated: "45", calculated: "40" }]);
    assert.equal(r.notOnOrder[0].invoicedAmount, "15");
  });

  test("no subtotal check when a line amount is unknown", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10 }]);
    const r = matchInvoice(
      invoice([inv({ supplierSku: "T", quantity: "10" })], { subtotal: "99" }),
      o,
      receiving,
    );
    assert.deepEqual(r.flags, []);
  });

  test("subtotal + tax + shipping that is not the total", () => {
    const { order: o, receiving } = order([{ title: "Tape", sku: "T", ordered: 10 }]);
    const r = matchInvoice(
      invoice([inv({ supplierSku: "T", quantity: "10", unitPrice: "2.50" })], {
        subtotal: "25.00",
        tax: "5.00",
        shipping: "4.99",
        total: "35.00",
      }),
      o,
      receiving,
    );
    assert.deepEqual(r.flags, [{ kind: "total_does_not_add_up", stated: "35", calculated: "34.99" }]);
  });
});
