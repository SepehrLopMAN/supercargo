// Loads what the Reorder page needs: the items the merchant buys, their stock, units still on
// placed purchase orders, and the merchant's sales file. Sources are passed in, so this is
// tested without Shopify or a database.

import { decodeText } from "./invoice-reader/csv.ts";
import { onOrderNotShipped } from "./on-order.ts";
import type { OnOrderSource } from "./on-order.ts";
import { buildReorderPage } from "./reorder-page.ts";
import type { ReorderItem, ReorderOptions, ReorderPage } from "./reorder-page.ts";
import { parseSalesCsv } from "./sales-csv.ts";
import type { InventoryItem } from "./shopify/inventory.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import type { Shipment } from "./shopify/shipments.ts";

export interface SupplierLink {
  inventoryItemId: string;
  supplierSku: string | null;
  packSize: number;
  leadTimeOverrideDays: number | null;
  supplier: { id: string; name: string; leadTimeDays: number | null };
}

export interface ReorderSources {
  /** Every item linked to a saved supplier. */
  listSupplierLinks: () => Promise<SupplierLink[]>;
  /** Inventory item ids of every product with a vendor. */
  listVendorItemIds: () => Promise<string[]>;
  getInventoryItems: (ids: readonly string[]) => Promise<Map<string, InventoryItem>>;
  listPurchaseOrders: () => Promise<PurchaseOrder[]>;
  listShipments: (purchaseOrderId: string) => Promise<Shipment[]>;
}

/** Most bytes accepted for a sales file. */
export const MAX_SALES_FILE_BYTES = 5 * 1024 * 1024;
/** Most bytes read from the whole form: the file plus room for the other fields and boundaries. */
export const MAX_REORDER_REQUEST_BYTES = MAX_SALES_FILE_BYTES + 64 * 1024;
export const MAX_WINDOW_DAYS = 365;
export const MAX_COVER_DAYS = 365;

export interface ReorderForm {
  salesText: string;
  options: ReorderOptions;
}

function days(value: FormDataEntryValue | null, min: number, max: number): number | null {
  if (typeof value !== "string" || !/^\d+$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return n >= min && n <= max ? n : null;
}

/** Checks the form: a CSV file within the size limit, the days the file covers and the cover days. */
export async function readReorderForm(
  form: FormData,
  defaultLeadTimeDays: number,
): Promise<{ ok: true; form: ReorderForm } | { ok: false; error: string }> {
  const file = form.get("sales");
  if (!(file instanceof Blob) || file.size === 0) {
    return { ok: false, error: "Choose your sales file (CSV)" };
  }
  if (file.size > MAX_SALES_FILE_BYTES) {
    return { ok: false, error: "The sales file is larger than 5 MB" };
  }
  const windowDays = days(form.get("windowDays"), 1, MAX_WINDOW_DAYS);
  if (windowDays === null) {
    return { ok: false, error: `Days the file covers: a whole number from 1 to ${MAX_WINDOW_DAYS}` };
  }
  const coverDays = days(form.get("coverDays"), 0, MAX_COVER_DAYS);
  if (coverDays === null) {
    return { ok: false, error: `Days of stock to cover: a whole number from 0 to ${MAX_COVER_DAYS}` };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return {
    ok: true,
    form: { salesText: decodeText(bytes), options: { windowDays, coverDays, defaultLeadTimeDays } },
  };
}

export type ReorderLoad =
  | {
      ok: true;
      page: ReorderPage;
      sales: { rows: number; skipped: number; truncated: boolean };
      currency: string | null;
    }
  | { ok: false; error: string };

function toItem(stock: InventoryItem, link: SupplierLink | undefined): ReorderItem {
  return {
    inventoryItemId: stock.id,
    title: stock.displayName,
    sku: stock.sku,
    vendor: stock.vendor,
    supplier: link?.supplier ?? null,
    supplierSku: link?.supplierSku ?? null,
    packSize: link?.packSize ?? 1,
    leadTimeOverrideDays: link?.leadTimeOverrideDays ?? null,
    available: stock.levels.reduce((sum, level) => sum + level.available, 0),
    incoming: stock.levels.reduce((sum, level) => sum + level.incoming, 0),
    unitCost: stock.unitCost?.amount ?? null,
  };
}

/**
 * Builds the Reorder page from the sales file and the store. Items not tracked in Shopify have
 * no stock to compare and are left out. Shopify failures are left to the caller.
 */
export async function loadReorderPage(
  sources: ReorderSources,
  form: ReorderForm,
): Promise<ReorderLoad> {
  const sales = parseSalesCsv(form.salesText);
  if (!sales.ok) return { ok: false, error: sales.error };

  const [links, vendorIds, orders] = await Promise.all([
    sources.listSupplierLinks(),
    sources.listVendorItemIds(),
    sources.listPurchaseOrders(),
  ]);
  const linkByItem = new Map(links.map((link) => [link.inventoryItemId, link]));
  const stock = await sources.getInventoryItems([
    ...new Set([...links.map((l) => l.inventoryItemId), ...vendorIds]),
  ]);

  const placed = orders.filter((order) => order.status === "ORDERED");
  const onOrderSources: OnOrderSource[] = [];
  for (const order of placed) {
    onOrderSources.push({ order, shipments: await sources.listShipments(order.id) });
  }
  const onOrder = onOrderNotShipped(onOrderSources);

  const items: ReorderItem[] = [];
  let currency: string | null = null;
  for (const item of stock.values()) {
    if (!item.tracked) continue;
    items.push(toItem(item, linkByItem.get(item.id)));
    currency ??= item.unitCost?.currencyCode ?? null;
  }
  return {
    ok: true,
    page: buildReorderPage(items, onOrder, sales.units, form.options),
    sales: { rows: sales.rows, skipped: sales.skipped, truncated: sales.truncated },
    currency,
  };
}
