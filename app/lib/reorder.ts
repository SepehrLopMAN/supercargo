// Reorder suggestion (docs/architecture.md, "Reorder"). Plain arithmetic, no AI.
// suggested = max(0, dailySales × (leadTimeDays + coverDays) − (onHand + incoming + onOrder)),
// rounded up, then rounded up to the supplier's pack size.

export type ReorderInput = {
  unitsSold: number; // units sold in the sales window
  windowDays: number; // length of the sales window
  onHand: number; // available now, all locations
  incoming: number; // Shopify's incoming: on a shipment, not yet received
  onOrder: number; // on a placed purchase order, not yet shipped (app/lib/on-order.ts)
  leadTimeDays: number;
  coverDays: number;
  packSize?: number; // supplier sells in multiples of this (default 1)
};

export type ReorderResult = { dailySales: number; need: number; suggested: number };

export function suggestReorder(i: ReorderInput): ReorderResult {
  if (i.windowDays <= 0) throw new Error("windowDays must be > 0");
  const dailySales = i.unitsSold / i.windowDays;
  const need = dailySales * (i.leadTimeDays + i.coverDays) - (i.onHand + i.incoming + i.onOrder);
  const pack = i.packSize && i.packSize > 1 ? i.packSize : 1;
  // Round to 6 decimals first so float noise (e.g. 29.6000000001) doesn't add a unit.
  const units = Math.ceil(Math.round(Math.max(0, need) * 1e6) / 1e6);
  const suggested = Math.ceil(units / pack) * pack;
  return { dailySales, need, suggested };
}

export type VariantRow = {
  variantId: string;
  sku: string;
  name: string;
  supplier: string;
  onHand: number;
  incoming: number;
  onOrder: number;
  unitsSold: number;
};

export type SupplierGroup = {
  supplier: string;
  lines: (VariantRow & ReorderResult)[];
  totalUnits: number;
};

export function groupBySupplier(
  rows: VariantRow[],
  opts: { windowDays: number; leadTimeDays: number; coverDays: number },
): SupplierGroup[] {
  const groups = new Map<string, SupplierGroup>();
  for (const row of rows) {
    const result = suggestReorder({ ...opts, ...row });
    const key = row.supplier || "(no supplier)";
    const g = groups.get(key) ?? { supplier: key, lines: [], totalUnits: 0 };
    g.lines.push({ ...row, ...result });
    g.totalUnits += result.suggested;
    groups.set(key, g);
  }
  for (const g of groups.values()) g.lines.sort((a, b) => b.suggested - a.suggested);
  return [...groups.values()].sort((a, b) => b.totalUnits - a.totalUnits);
}
