// Run: node --test app/lib/reorder.test.ts   (Node 22.18+ strips the types itself)
import { test } from "node:test";
import assert from "node:assert/strict";
import { suggestReorder, groupBySupplier } from "./reorder.ts";

test("worked example: mug 1.4/day × (14+30) − 32 → 30", () => {
  const r = suggestReorder({ unitsSold: 42, windowDays: 30, onHand: 20, incoming: 12, onOrder: 0, leadTimeDays: 14, coverDays: 30 });
  assert.equal(r.suggested, 30);
});

test("enough stock → 0, never negative", () => {
  const r = suggestReorder({ unitsSold: 3, windowDays: 30, onHand: 100, incoming: 0, onOrder: 0, leadTimeDays: 14, coverDays: 30 });
  assert.equal(r.suggested, 0);
});

test("pack size rounds up to a full pack", () => {
  const r = suggestReorder({ unitsSold: 42, windowDays: 30, onHand: 20, incoming: 12, onOrder: 0, leadTimeDays: 14, coverDays: 30, packSize: 12 });
  assert.equal(r.suggested, 36);
});

test("no sales → 0", () => {
  assert.equal(suggestReorder({ unitsSold: 0, windowDays: 30, onHand: 0, incoming: 0, onOrder: 0, leadTimeDays: 14, coverDays: 30 }).suggested, 0);
});

test("groups by supplier, biggest order first", () => {
  const base = { onHand: 0, incoming: 0, onOrder: 0, unitsSold: 30, name: "x", variantId: "v" };
  const groups = groupBySupplier(
    [
      { ...base, sku: "A1", supplier: "Alpha" },
      { ...base, sku: "B1", supplier: "Beta" },
      { ...base, sku: "B2", supplier: "Beta" },
    ],
    { windowDays: 30, leadTimeDays: 10, coverDays: 20 },
  );
  assert.deepEqual(groups.map((g) => [g.supplier, g.totalUnits]), [["Beta", 60], ["Alpha", 30]]);
});

test("stock on order counts like stock on hand", () => {
  const r = suggestReorder({ unitsSold: 42, windowDays: 30, onHand: 20, incoming: 12, onOrder: 10, leadTimeDays: 14, coverDays: 30 });
  assert.equal(r.suggested, 20);
});
