// The Reorder page: per item the numbers behind the suggestion, grouped by supplier, and a
// CSV per supplier to create the purchase order in Shopify. The arithmetic is suggestReorder.

import type { OnOrderEntry } from "./on-order.ts";
import { suggestReorder } from "./reorder.ts";
import { skuKey } from "./sales-csv.ts";
import { matchKey } from "./supplier-names.ts";

/** Days of stock the order should cover after it arrives, unless the merchant picks another. */
export const DEFAULT_COVER_DAYS = 30;
/** Lead time when neither the item nor its supplier has one. */
export const DEFAULT_LEAD_TIME_DAYS = 14;
/** The largest quantity the page accepts for one line. */
export const MAX_QUANTITY = 1_000_000;

export interface ReorderItem {
  inventoryItemId: string;
  title: string;
  sku: string | null;
  /** The product's vendor in Shopify. */
  vendor: string;
  /** The saved supplier the item is linked to. */
  supplier: { id: string; name: string; leadTimeDays: number | null } | null;
  supplierSku: string | null;
  packSize: number;
  leadTimeOverrideDays: number | null;
  /** Available now, summed over locations. */
  available: number;
  /** Shopify's incoming: units on shipments in transit. */
  incoming: number;
  /** Unit cost in Shopify as a decimal string, if set. */
  unitCost: string | null;
}

export interface ReorderOptions {
  /** Days the sales file covers. */
  windowDays: number;
  coverDays: number;
  defaultLeadTimeDays: number;
}

export type LeadTimeSource = "item" | "supplier" | "default";

export interface ReorderLine {
  inventoryItemId: string;
  title: string;
  sku: string | null;
  supplierSku: string | null;
  unitCost: string | null;
  available: number;
  incoming: number;
  onOrder: number;
  /** "6 on #PO12, 4 on #PO15", or null with nothing on order. */
  onOrderFrom: string | null;
  /** Units sold in the window; null when the sales file has no row for the SKU. */
  unitsSold: number | null;
  /** Units a day, two decimals, for display. */
  dailySales: string;
  leadTimeDays: number;
  leadTimeFrom: LeadTimeSource;
  packSize: number;
  suggested: number;
  /** The numbers the suggestion came from, in words. */
  why: string;
}

export interface ReorderGroup {
  /** Stable form key: "supplier:<id>", "vendor:<match key>" or "none". */
  key: string;
  name: string;
  kind: "supplier" | "vendor" | "none";
  lines: ReorderLine[];
  totalUnits: number;
}

export interface ReorderPage {
  groups: ReorderGroup[];
  /** Items with enough stock for the lead time and cover. */
  enough: number;
  /** Items with a SKU the sales file doesn't list, or no SKU (counted as no sales). */
  noSales: number;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function leadTime(item: ReorderItem, fallback: number): { days: number; from: LeadTimeSource } {
  if (item.leadTimeOverrideDays !== null) return { days: item.leadTimeOverrideDays, from: "item" };
  if (item.supplier?.leadTimeDays != null) {
    return { days: item.supplier.leadTimeDays, from: "supplier" };
  }
  return { days: fallback, from: "default" };
}

/** Works out one item's suggestion with the numbers behind it. */
export function reorderLine(
  item: ReorderItem,
  onOrder: OnOrderEntry | undefined,
  sales: ReadonlyMap<string, number>,
  options: ReorderOptions,
): ReorderLine {
  const unitsSold = item.sku ? (sales.get(skuKey(item.sku)) ?? null) : null;
  const lead = leadTime(item, options.defaultLeadTimeDays);
  const pack = Number.isInteger(item.packSize) && item.packSize > 1 ? item.packSize : 1;
  const onOrderUnits = onOrder?.units ?? 0;
  const result = suggestReorder({
    unitsSold: unitsSold ?? 0,
    windowDays: options.windowDays,
    onHand: item.available,
    incoming: item.incoming,
    onOrder: onOrderUnits,
    leadTimeDays: lead.days,
    coverDays: options.coverDays,
    packSize: pack,
  });
  const days = lead.days + options.coverDays;
  const covers = Math.ceil(Math.round(result.dailySales * days * 1e6) / 1e6);
  const dailySales = result.dailySales.toFixed(2);
  const sold =
    unitsSold === null
      ? "No sales recorded"
      : `Sold ${unitsSold} in ${options.windowDays} days (${dailySales} a day)`;
  const stock = `has ${item.available} available, ${item.incoming} incoming, ${onOrderUnits} on order`;
  let why = `${sold}; needs ${covers} for ${lead.days} days' lead time (${lead.from}) + ${options.coverDays} days' cover; ${stock}`;
  if (result.suggested > 0 && pack > 1) why += `; rounded up to packs of ${pack}`;
  return {
    inventoryItemId: item.inventoryItemId,
    title: item.title,
    sku: item.sku,
    supplierSku: item.supplierSku,
    unitCost: item.unitCost,
    available: item.available,
    incoming: item.incoming,
    onOrder: onOrderUnits,
    onOrderFrom: onOrder
      ? onOrder.orders.map((o) => `${o.units} on ${o.name}`).join(", ")
      : null,
    unitsSold,
    dailySales,
    leadTimeDays: lead.days,
    leadTimeFrom: lead.from,
    packSize: pack,
    suggested: result.suggested,
    why: `${why} → ${plural(result.suggested, "unit", "units")}`,
  };
}

function groupOf(item: ReorderItem): Pick<ReorderGroup, "key" | "name" | "kind"> {
  if (item.supplier) {
    return { key: `supplier:${item.supplier.id}`, name: item.supplier.name, kind: "supplier" };
  }
  const vendorKey = matchKey(item.vendor);
  if (vendorKey !== "") {
    return { key: `vendor:${vendorKey}`, name: item.vendor.trim(), kind: "vendor" };
  }
  return { key: "none", name: "No supplier", kind: "none" };
}

const KIND_ORDER = { supplier: 0, vendor: 1, none: 2 } as const;

/**
 * Items that need ordering, grouped: saved suppliers first, then product vendors, then
 * "No supplier", each by name. Within a group the largest suggestion comes first.
 */
export function buildReorderPage(
  items: readonly ReorderItem[],
  onOrder: ReadonlyMap<string, OnOrderEntry>,
  sales: ReadonlyMap<string, number>,
  options: ReorderOptions,
): ReorderPage {
  const groups = new Map<string, ReorderGroup>();
  let enough = 0;
  let noSales = 0;
  for (const item of items) {
    const line = reorderLine(item, onOrder.get(item.inventoryItemId), sales, options);
    if (line.unitsSold === null) noSales++;
    if (line.suggested === 0) {
      if (line.unitsSold !== null) enough++;
      continue;
    }
    const meta = groupOf(item);
    const group = groups.get(meta.key) ?? { ...meta, lines: [], totalUnits: 0 };
    group.lines.push(line);
    group.totalUnits += line.suggested;
    groups.set(meta.key, group);
  }
  for (const g of groups.values()) {
    g.lines.sort((a, b) => b.suggested - a.suggested || a.title.localeCompare(b.title));
  }
  return {
    groups: [...groups.values()].sort(
      (a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name),
    ),
    enough,
    noSales,
  };
}

/** Error text for a quantity that isn't a whole number from 0 to MAX_QUANTITY. */
export const QUANTITY_ERROR = `Each quantity must be a whole number from 0 to ${MAX_QUANTITY.toLocaleString("en-US")}`;

/**
 * A quantity the merchant typed: null for an empty field (the suggestion stays), a number for
 * a whole number from 0 to MAX_QUANTITY, "invalid" for anything else.
 */
export function parseQuantity(value: string): number | null | "invalid" {
  const text = value.trim();
  if (text === "") return null;
  if (!/^\d+$/.test(text) || Number(text) > MAX_QUANTITY) return "invalid";
  return Number(text);
}

/** A CSV cell: quoted when needed; a leading formula character is neutralised with "'". */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const PURCHASE_ORDER_CSV_COLUMNS = [
  "SKU",
  "Supplier SKU",
  "Product",
  "Quantity",
  "Cost",
] as const;

/**
 * One supplier's lines as a CSV for a purchase order: the merchant's quantity where they
 * changed it, else the suggestion; lines at 0 are left out. Null when nothing is left.
 */
export function purchaseOrderCsv(
  group: ReorderGroup,
  quantities: ReadonlyMap<string, number>,
): string | null {
  const rows: string[] = [];
  for (const line of group.lines) {
    const qty = quantities.get(line.inventoryItemId) ?? line.suggested;
    if (qty <= 0) continue;
    rows.push(
      [line.sku ?? "", line.supplierSku ?? "", line.title, String(qty), line.unitCost ?? ""]
        .map(csvCell)
        .join(","),
    );
  }
  if (rows.length === 0) return null;
  return `${[PURCHASE_ORDER_CSV_COLUMNS.join(","), ...rows].join("\r\n")}\r\n`;
}
