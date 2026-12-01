// Run: node --test app/lib/cost-update.test.ts
// Writing accepted prices to Shopify as unit costs. All data is synthetic.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { planCostUpdates, stateNote, updateCosts } from "./cost-update.ts";
import type { CostReads, CostUpdateStore, CostUpdateSummary } from "./cost-update.ts";
import type { CostChange } from "./invoice-approve.ts";
import { allFlags, reviewInvoice } from "./invoice-review.ts";
import type { ReviewInvoice, ReviewSources, StoredDecision, StoredValues } from "./invoice-review.ts";
import type { Money } from "./shopify/client.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";

const ITEM_1 = "gid://shopify/InventoryItem/1";
const ITEM_2 = "gid://shopify/InventoryItem/2";
const PO_ID = "gid://shopify/InventoryPurchaseOrder/1";
const eur = (amount: string): Money => ({ amount, currencyCode: "EUR" });

function change(fields: Partial<CostChange> = {}): CostChange {
  return { item: "Amber Glass Jar · 250 ml", sku: "JAR-250", inventoryItemId: ITEM_1, from: "1.2", to: "1.25", ...fields };
}

describe("planCostUpdates", () => {
  test("updates a cost that differs, and leaves one Shopify already has", () => {
    const plan = planCostUpdates(
      [change(), change({ item: "Metal Lid", sku: "LID", inventoryItemId: ITEM_2, from: "0.4", to: "0.45" })],
      new Map([[ITEM_1, eur("1.20")], [ITEM_2, eur("0.450")]]),
      "EUR",
      "EUR",
    );
    assert.deepEqual(
      plan.rows.map((r) => [r.item, r.current, r.to, r.state]),
      [
        ["Amber Glass Jar · 250 ml", "1.20", "1.25", "update"],
        ["Metal Lid", "0.450", "0.45", "same"],
      ],
    );
    assert.equal(plan.toWrite, 1);
    assert.equal(plan.shopCurrency, "EUR");
  });

  test("sets a cost on an item that has none", () => {
    const plan = planCostUpdates([change()], new Map([[ITEM_1, null]]), "EUR", "EUR");
    assert.deepEqual(plan.rows.map((r) => [r.current, r.state]), [[null, "update"]]);
  });

  test("skips a deleted item, another currency, and two different prices for one item", () => {
    const missing = planCostUpdates([change({ inventoryItemId: null }), change({ inventoryItemId: ITEM_2 })], new Map(), "EUR", "EUR");
    assert.deepEqual(missing.rows.map((r) => r.state), ["no_item", "no_item"]);

    const currency = planCostUpdates([change()], new Map([[ITEM_1, eur("1.20")]]), "USD", "EUR");
    assert.deepEqual(currency.rows.map((r) => r.state), ["currency"]);
    const itemCurrency = planCostUpdates([change()], new Map([[ITEM_1, { amount: "1.2", currencyCode: "GBP" }]]), "EUR", "EUR");
    assert.deepEqual(itemCurrency.rows.map((r) => r.state), ["currency"]);

    const conflict = planCostUpdates([change(), change({ to: "1.30" })], new Map([[ITEM_1, eur("1.20")]]), "EUR", "EUR");
    assert.deepEqual(conflict.rows.map((r) => r.state), ["conflict"]);
    assert.equal(conflict.toWrite, 0);
    // The same price on two lines is one change, not a conflict.
    const repeated = planCostUpdates([change(), change({ to: "1.250" })], new Map([[ITEM_1, eur("1.20")]]), "EUR", "EUR");
    assert.deepEqual(repeated.rows.map((r) => r.state), ["update"]);
  });

  test("every state but update explains itself", () => {
    assert.equal(stateNote("update"), null);
    for (const state of ["same", "no_item", "currency", "conflict"] as const) {
      assert.ok(stateNote(state));
    }
  });
});

// One order line, billed at 1.25 instead of 1.20 and received in full.
function order(): PurchaseOrder {
  return {
    id: PO_ID,
    name: "#PO1",
    status: "ORDERED",
    currency: "EUR",
    supplierName: "Kestrel Supply",
    createdAt: "2026-01-05T10:00:00Z",
    orderedAt: "2026-01-06T09:00:00Z",
    lines: [
      {
        id: "po-line-1",
        title: "Amber Glass Jar",
        variantTitle: "250 ml",
        supplierSku: "GJ-250",
        inventoryItemId: ITEM_1,
        sku: "JAR-250",
        quantity: 10,
        unitCost: eur("1.20"),
      },
    ],
  } as PurchaseOrder;
}

const SOURCES: ReviewSources = {
  getOrder: async () => order(),
  listShipments: async () => [
    {
      id: "s1",
      name: "S1",
      status: "RECEIVED",
      transferId: "t1",
      lines: [{ id: "sl1", inventoryItemId: ITEM_1, quantity: 10, accepted: 10, rejected: 0, unreceived: 0 }],
    },
  ],
  savedSupplierSkus: async () => new Map(),
};

const VALUES: StoredValues = {
  header: { invoiceNo: "SG-1", invoiceDate: "2026-01-10", currency: "EUR", subtotal: "12.5", tax: "0", shipping: null, total: "12.5" },
  lines: [
    { id: "l1", description: "Amber jar 250ml", supplierSku: "GJ-250", quantity: "10", unitPrice: "1.25", lineTotal: "12.5", confidence: null },
  ],
};

async function acceptedPrice(): Promise<StoredDecision[]> {
  const outcome = await reviewInvoice(PO_ID, VALUES, [], SOURCES);
  assert.ok(outcome.ok);
  const flag = allFlags(outcome.review).find((f) => f.key === "l1:price_differs");
  assert.ok(flag);
  return [{ flagKey: flag.key, flagValues: flag.values, decision: "accept", note: null }];
}

async function fixture(status = "approved", costsUpdatedAt: Date | null = null) {
  const invoice: ReviewInvoice & { costsUpdatedAt: Date | null } = {
    id: "inv-1",
    status,
    purchaseOrderId: PO_ID,
    purchaseOrderName: "#PO1",
    fileName: "SG-1.pdf",
    storageKey: null,
    ...VALUES.header,
    lines: VALUES.lines,
    decisions: await acceptedPrice(),
    costsUpdatedAt,
  };
  const records: { summary: CostUpdateSummary; complete: boolean }[] = [];
  const store: CostUpdateStore = {
    get: async (id) => (id === invoice.id ? invoice : null),
    recordCostUpdate: async (_id, summary, complete) => {
      records.push({ summary, complete });
    },
  };
  return { store, records };
}

function reads(cost: string | null = "1.20"): CostReads {
  return {
    unitCosts: async (ids) => new Map(ids.map((id) => [id, cost === null ? null : eur(cost)])),
    shopCurrency: async () => "EUR",
  };
}

describe("updateCosts", () => {
  test("writes the accepted price, records it, and marks the step done", async () => {
    const { store, records } = await fixture();
    const writes: [string, string][] = [];
    const result = await updateCosts(store, "inv-1", SOURCES, reads(), async (id, cost) => {
      writes.push([id, cost]);
      return null;
    });
    assert.deepEqual(writes, [[ITEM_1, "1.25"]]);
    assert.ok(result.ok);
    assert.deepEqual(result.summary.updated, [{ item: "Amber Glass Jar · 250 ml", sku: "JAR-250", from: "1.20", to: "1.25" }]);
    assert.deepEqual(records.map((r) => r.complete), [true]);
  });

  test("writes nothing when Shopify already has the cost, and still closes the step", async () => {
    const { store, records } = await fixture();
    const result = await updateCosts(store, "inv-1", SOURCES, reads("1.25"), async () => {
      throw new Error("should not write");
    });
    assert.ok(result.ok);
    assert.equal(result.summary.updated.length, 0);
    assert.equal(result.summary.skipped.length, 1);
    assert.deepEqual(records.map((r) => r.complete), [true]);
  });

  test("a refusal is recorded but leaves the step open for a retry", async () => {
    const { store, records } = await fixture();
    const result = await updateCosts(store, "inv-1", SOURCES, reads(), async () => "Item not found");
    assert.equal(result.ok, false);
    assert.match(result.ok ? "" : result.error, /Item not found/);
    assert.deepEqual(records.map((r) => [r.complete, r.summary.failed.length]), [[false, 1]]);
  });

  test("a thrown error is recorded as a failed attempt, then passed on", async () => {
    const { store, records } = await fixture();
    const boom = new Error("Shopify unreachable");
    await assert.rejects(
      updateCosts(store, "inv-1", SOURCES, reads(), async () => {
        throw boom;
      }),
      boom,
    );
    assert.deepEqual(
      records.map((r) => [r.complete, r.summary.failed.map((f) => f.reason)]),
      [[false, ["Shopify unreachable"]]],
    );
  });

  test("refuses before approval, after the step is done, and for a missing order", async () => {
    const never = async () => {
      throw new Error("should not write");
    };
    const draft = await fixture("reviewed");
    assert.deepEqual(await updateCosts(draft.store, "inv-1", SOURCES, reads(), never), {
      ok: false,
      error: "Approve the invoice before updating costs",
    });
    const done = await fixture("approved", new Date());
    assert.deepEqual(await updateCosts(done.store, "inv-1", SOURCES, reads(), never), {
      ok: false,
      error: "The costs from this invoice were already updated",
    });
    const gone = await fixture();
    const result = await updateCosts(gone.store, "inv-1", { ...SOURCES, getOrder: async () => null }, reads(), never);
    assert.deepEqual(result, { ok: false, error: "The purchase order no longer exists in Shopify" });
    assert.equal((await updateCosts(gone.store, "nope", SOURCES, reads(), never)).ok, false);
    assert.deepEqual([...draft.records, ...done.records, ...gone.records], []);
  });
});
