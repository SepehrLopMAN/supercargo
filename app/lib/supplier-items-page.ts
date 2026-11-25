// Data and form handling for a supplier's items page: which stock items the merchant buys
// from this supplier, and in what pack size, under which supplier SKU, with what lead time.
//
// The items offered are the ones Shopify ties to the supplier's name: variants of products
// whose vendor is one of the supplier's spellings, and lines on its purchase orders. An item
// becomes the supplier's own once the merchant saves something for it (a SupplierItem row).

import { itemTitle } from "./item-title.ts";
import { MAX_DAYS, MAX_PACK_SIZE, MAX_SKU_LENGTH } from "./limits.ts";
import { readFromShopify } from "./load-problem.ts";
import type { LoadProblem, ReportLoadFailure } from "./load-problem.ts";
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  normalizeSupplierName,
} from "./shop-data.ts";
import type { ShopData } from "./shop-data.ts";
import type { StockItem } from "./shopify/inventory.ts";
import type {
  PurchaseOrder,
  PurchaseOrderSummary,
} from "./shopify/purchase-orders.ts";
import { matchNames } from "./supplier-names.ts";
import { shopifySightings } from "./suppliers-page.ts";
import type { SavedSupplier } from "./suppliers-page.ts";

export const ITEMS_PER_PAGE = 50;
/** Items linked to another supplier are listed up to this many; the page gives the full count. */
export const LINKED_ELSEWHERE_SHOWN = 50;

const ITEM_GID_PREFIX = "gid://shopify/InventoryItem/";
const ITEM_KEY = /^\d{1,20}$/;
// One page of rows, with room to spare. Only stops a hand-made request from writing without end.
const MAX_ITEMS_PER_SAVE = 200;

/** Where Shopify ties an item to the supplier. Empty for an item that is only saved here. */
export type ItemSource = "vendor" | "purchase_order";

/** A saved link between an inventory item and a supplier. */
export interface ItemLink {
  inventoryItemId: string;
  supplierId: string;
  supplierSku: string | null;
  packSize: number;
  leadTimeOverrideDays: number | null;
}

/** One row's fields as text, as a form shows and submits them. */
export interface ItemFormValues {
  packSize: string;
  supplierSku: string;
  leadTimeDays: string;
}

export interface SupplierItemRow {
  /** The number at the end of the inventory item's ID. Names the row's form fields. */
  key: string;
  name: string;
  /** The item's own SKU in Shopify, when known. */
  sku: string | null;
  sources: ItemSource[];
  /**
   * The supplier SKU on the supplier's newest purchase order that has one for this item,
   * other than the item's own SKU (which Shopify copies onto new lines). Shown next to the
   * field as a hint. It is not put into the field: a value the merchant
   * never typed would be saved with the next save of the page.
   */
  skuOnOrders: string | null;
  /** Whether something is saved for this item and supplier. */
  saved: boolean;
  /** Saved values, or for an unsaved item the defaults: pack size 1 and nothing else. */
  values: ItemFormValues;
}

export interface LinkedElsewhereRow {
  key: string;
  name: string;
  sku: string | null;
  supplier: { id: string; name: string };
}

export interface SupplierItemsPage {
  supplier: { id: string; name: string; leadTimeDays: number | null };
  /** One page of the items that can be edited, sorted by name. */
  rows: SupplierItemRow[];
  page: number;
  pageCount: number;
  totalItems: number;
  /** How many of all the supplier's items have something saved. */
  savedItems: number;
  /** Items Shopify ties to this supplier that are saved for another one. Never moved silently. */
  linkedElsewhere: LinkedElsewhereRow[];
  linkedElsewhereTotal: number;
  /**
   * Set when something could not be read from Shopify. The rows are then not reliable: saved
   * items are still listed, but items that would have been found may be missing, and without
   * the store's name an item of the store's own may be listed.
   */
  shopifyProblem: LoadProblem | null;
}

export interface SupplierItemSources {
  listSuppliers: () => Promise<SavedSupplier[]>;
  listVendors: () => Promise<string[]>;
  getShopName: () => Promise<string | null>;
  /** Every purchase order, without lines: their supplier names. */
  listOrders: () => Promise<PurchaseOrderSummary[]>;
  /** The given orders with their lines: only the supplier's own are read. */
  getOrders: (ids: string[]) => Promise<PurchaseOrder[]>;
  /** Variants of the products with one of these vendor names; Shopify may match loosely. */
  listVariantsByVendor: (vendors: string[]) => Promise<StockItem[]>;
  /** Names for inventory items by ID; an item that no longer exists is absent. */
  getItemNames: (inventoryItemIds: string[]) => Promise<Map<string, StockItem>>;
  listLinksForSupplier: (supplierId: string) => Promise<ItemLink[]>;
  listLinksForItems: (inventoryItemIds: string[]) => Promise<ItemLink[]>;
  reportFailure?: ReportLoadFailure;
}

interface FoundItem {
  name: string;
  sku: string | null;
  sources: Set<ItemSource>;
  /** The supplier SKU on the newest of the supplier's orders that has one for this item. */
  orderSku: string | null;
  orderSkuDate: string;
}

const SOURCE_ORDER: ItemSource[] = ["vendor", "purchase_order"];

/** "123" from "gid://shopify/InventoryItem/123". */
export function itemKey(inventoryItemId: string): string {
  return inventoryItemId.slice(inventoryItemId.lastIndexOf("/") + 1);
}

function compareKeys(a: string, b: string): number {
  return a.length - b.length || a.localeCompare(b);
}

function formValues(link: ItemLink | undefined): ItemFormValues {
  if (!link) return { packSize: "1", supplierSku: "", leadTimeDays: "" };
  return {
    packSize: String(link.packSize),
    supplierSku: link.supplierSku ?? "",
    leadTimeDays:
      link.leadTimeOverrideDays === null
        ? ""
        : String(link.leadTimeOverrideDays),
  };
}

/**
 * Loads a supplier's items page, or null when the supplier is not in this shop.
 *
 * Which Shopify names belong to the supplier is decided by `matchNames`, as on the suppliers
 * list, so the two pages never disagree. A Shopify API failure leaves the page usable:
 * `shopifyProblem` says that rows are missing. Anything else is rethrown.
 */
export async function loadSupplierItemsPage(
  sources: SupplierItemSources,
  supplierId: string,
  requestedPage: number,
): Promise<SupplierItemsPage | null> {
  const saved = await sources.listSuppliers();
  const supplier = saved.find((candidate) => candidate.id === supplierId);
  if (!supplier) return null;

  const report = sources.reportFailure;
  const [vendors, shopName, orders, ownLinks] = await Promise.all([
    readFromShopify("product vendors", sources.listVendors, report),
    readFromShopify("shop name", sources.getShopName, report),
    readFromShopify("purchase orders", sources.listOrders, report),
    sources.listLinksForSupplier(supplierId),
  ]);
  const orderList = orders.ok ? orders.value : [];

  // 1. The spellings Shopify uses for this supplier.
  const sightings = shopifySightings(
    vendors.ok ? vendors.value : [],
    orderList.flatMap((order) => order.supplierName ?? []),
    shopName.ok ? shopName.value : null,
    saved,
  );
  const { matched } = matchNames(
    sightings,
    saved.map((candidate) => ({
      id: candidate.id,
      name: candidate.name,
      aliases: candidate.aliases.map((alias) => alias.name),
    })),
  );
  const spellings = new Set(
    (matched.get(supplierId)?.spellings ?? []).map(normalizeSupplierName),
  );
  const isOwnSpelling = (name: string) =>
    spellings.has(normalizeSupplierName(name));
  const vendorNames = [
    ...new Set(
      sightings
        .filter(
          (sighting) =>
            sighting.source === "vendor" && isOwnSpelling(sighting.name),
        )
        .map((sighting) => sighting.name),
    ),
  ];

  // 2. The items Shopify ties to those spellings: variants by vendor, and the lines of the
  //    supplier's own purchase orders (the other orders' lines are never read).
  const ownOrderIds = orderList
    .filter(
      (order) =>
        order.supplierName !== null && isOwnSpelling(order.supplierName),
    )
    .map((order) => order.id);
  const [variants, ownOrders] = await Promise.all([
    vendorNames.length > 0
      ? readFromShopify(
          "variants by vendor",
          () => sources.listVariantsByVendor(vendorNames),
          report,
        )
      : { ok: true as const, value: [] },
    ownOrderIds.length > 0
      ? readFromShopify(
          "purchase orders of the supplier",
          () => sources.getOrders(ownOrderIds),
          report,
        )
      : { ok: true as const, value: [] },
  ]);

  const found = new Map<string, FoundItem>();
  for (const variant of variants.ok ? variants.value : []) {
    // Shopify's search may match more loosely than the name comparison used everywhere else.
    if (!isOwnSpelling(variant.vendor)) continue;
    if (found.has(variant.inventoryItemId)) continue;
    found.set(variant.inventoryItemId, {
      name: itemTitle(variant.productTitle, variant.variantTitle),
      sku: variant.sku,
      sources: new Set<ItemSource>(["vendor"]),
      orderSku: null,
      orderSkuDate: "",
    });
  }
  for (const order of ownOrders.ok ? ownOrders.value : []) {
    if (order.supplierName === null || !isOwnSpelling(order.supplierName)) {
      continue;
    }
    for (const line of order.lines) {
      // A line whose product was deleted names no item that could be saved.
      if (line.inventoryItemId === null) continue;
      const item = found.get(line.inventoryItemId) ?? {
        // The line's title is the product's name when the order was made; a variant found
        // by vendor above has the current one and wins.
        name: itemTitle(line.title, line.variantTitle),
        sku: line.sku,
        sources: new Set<ItemSource>(),
        orderSku: null,
        orderSkuDate: "",
      };
      item.sku ??= line.sku;
      item.sources.add("purchase_order");
      const orderSku = line.supplierSku?.trim() ?? "";
      // Shopify fills a new line's supplier SKU with the item's own SKU, so that value says
      // nothing about the supplier and is not offered as a hint.
      const isOwnSku =
        item.sku !== null &&
        orderSku.toLowerCase() === item.sku.trim().toLowerCase();
      // ISO timestamps sort correctly as strings.
      if (
        orderSku !== "" &&
        !isOwnSku &&
        order.createdAt >= item.orderSkuDate
      ) {
        item.orderSku = orderSku;
        item.orderSkuDate = order.createdAt;
      }
      found.set(line.inventoryItemId, item);
    }
  }

  // 3. What is saved: for the found items (any supplier), and for this supplier (any item).
  const linkByItem = new Map<string, ItemLink>();
  for (const link of await sources.listLinksForItems([...found.keys()])) {
    linkByItem.set(link.inventoryItemId, link);
  }
  for (const link of ownLinks) linkByItem.set(link.inventoryItemId, link);

  // Saved for this supplier but no longer tied to it in Shopify: still listed, so it can be
  // seen and changed. Its name has to be asked for.
  const unlisted = ownLinks
    .map((link) => link.inventoryItemId)
    .filter((id) => !found.has(id));
  const names =
    unlisted.length > 0
      ? await readFromShopify(
          "inventory item names",
          () => sources.getItemNames(unlisted),
          report,
        )
      : { ok: true as const, value: new Map<string, StockItem>() };
  for (const id of unlisted) {
    const item = names.ok ? names.value.get(id) : undefined;
    found.set(id, {
      name: item
        ? itemTitle(item.productTitle, item.variantTitle)
        : names.ok
          ? `Item ${itemKey(id)} (no longer in Shopify)`
          : `Item ${itemKey(id)}`,
      sku: item?.sku ?? null,
      sources: new Set<ItemSource>(),
      orderSku: null,
      orderSkuDate: "",
    });
  }

  // 4. Rows.
  const supplierNames = new Map(
    saved.map((candidate) => [candidate.id, candidate.name]),
  );
  const rows: SupplierItemRow[] = [];
  const linkedElsewhere: LinkedElsewhereRow[] = [];
  for (const [id, item] of found) {
    const link = linkByItem.get(id);
    if (link && link.supplierId !== supplierId) {
      linkedElsewhere.push({
        key: itemKey(id),
        name: item.name,
        sku: item.sku,
        supplier: {
          id: link.supplierId,
          name: supplierNames.get(link.supplierId) ?? "another supplier",
        },
      });
      continue;
    }
    rows.push({
      key: itemKey(id),
      name: item.name,
      sku: item.sku,
      sources: SOURCE_ORDER.filter((source) => item.sources.has(source)),
      saved: link !== undefined,
      skuOnOrders: item.orderSku,
      values: formValues(link),
    });
  }
  const byName = (
    a: { name: string; key: string },
    b: { name: string; key: string },
  ) => a.name.localeCompare(b.name) || compareKeys(a.key, b.key);
  rows.sort(byName);
  linkedElsewhere.sort(byName);

  const pageCount = Math.max(Math.ceil(rows.length / ITEMS_PER_PAGE), 1);
  const page = Math.min(Math.max(Math.trunc(requestedPage) || 1, 1), pageCount);

  return {
    supplier: {
      id: supplier.id,
      name: supplier.name,
      leadTimeDays: supplier.leadTimeDays,
    },
    rows: rows.slice((page - 1) * ITEMS_PER_PAGE, page * ITEMS_PER_PAGE),
    page,
    pageCount,
    totalItems: rows.length,
    savedItems: rows.filter((row) => row.saved).length,
    linkedElsewhere: linkedElsewhere.slice(0, LINKED_ELSEWHERE_SHOWN),
    linkedElsewhereTotal: linkedElsewhere.length,
    shopifyProblem: !vendors.ok
      ? vendors.problem
      : !orders.ok
        ? orders.problem
        : !ownOrders.ok
          ? ownOrders.problem
          : !variants.ok
            ? variants.problem
            : !names.ok
              ? names.problem
              : // Without the store's name, the vendor name Shopify writes on a product saved
                // without one cannot be told from a supplier's.
                !shopName.ok
                ? shopName.problem
                : null,
  };
}

export type ItemFormField = keyof ItemFormValues;

/** Messages per row key. `row` is for a problem with the item as a whole. */
export type ItemFormErrors = Record<
  string,
  Partial<Record<ItemFormField | "row", string>>
>;

export type SaveItemsResult =
  | { ok: true; saved: number }
  | {
      ok: false;
      /** What the merchant typed, per row key, so the form can be shown again as it was. */
      values: Record<string, ItemFormValues>;
      errors: ItemFormErrors;
      /** A problem with the request as a whole. */
      formError: string | null;
      /** Rows written before a later row failed. Zero when validation rejected the form. */
      saved: number;
    };

function text(form: FormData, field: string): string {
  const value = form.get(field);
  return typeof value === "string" ? value.trim() : "";
}

function wholeNumber(value: string, min: number, max: number): number | null {
  // Digits only: "1.5", "-3", "1e2" and "six" are rejected rather than rounded.
  if (!/^\d{1,9}$/.test(value)) return null;
  const number = Number(value);
  return number >= min && number <= max ? number : null;
}

interface ParsedItem {
  key: string;
  inventoryItemId: string;
  packSize: number;
  supplierSku: string | null;
  leadTimeOverrideDays: number | null;
}

/**
 * Saves the rows of a supplier's items form.
 *
 * Fields: one `item` per row (the row key) and, per key, `packSize:<key>`, `supplierSku:<key>`
 * and `leadTimeDays:<key>`. An empty pack size means 1; an empty lead time means the
 * supplier's own.
 *
 * - Nothing is written unless every row is valid.
 * - A row that was never saved and still has only the defaults (pack size 1, no SKU, no lead
 *   time) is skipped: it says nothing about the item.
 * - An item saved for another supplier is not moved; its row gets an error instead.
 *
 * Returns how many rows were created or changed. Throws NotFoundError when the supplier is
 * not in this shop.
 */
export async function saveSupplierItemsFromForm(
  data: ShopData,
  supplierId: string,
  form: FormData,
): Promise<SaveItemsResult> {
  const keys = [
    ...new Set(
      form
        .getAll("item")
        .filter((value): value is string => typeof value === "string"),
    ),
  ];
  const rejectForm = (formError: string): SaveItemsResult => ({
    ok: false,
    values: {},
    errors: {},
    formError,
    saved: 0,
  });
  if (keys.some((key) => !ITEM_KEY.test(key))) {
    return rejectForm("This form could not be read. Reload the page.");
  }
  if (keys.length > MAX_ITEMS_PER_SAVE) {
    return rejectForm("Too many items in one request");
  }

  const values: Record<string, ItemFormValues> = {};
  const errors: ItemFormErrors = {};
  const parsed: ParsedItem[] = [];
  for (const key of keys) {
    const row = {
      packSize: text(form, `packSize:${key}`),
      supplierSku: text(form, `supplierSku:${key}`),
      leadTimeDays: text(form, `leadTimeDays:${key}`),
    };
    values[key] = row;
    const rowErrors: ItemFormErrors[string] = {};

    const packSize =
      row.packSize === "" ? 1 : wholeNumber(row.packSize, 1, MAX_PACK_SIZE);
    if (packSize === null) {
      rowErrors.packSize = "Enter a whole number of 1 or more";
    }
    const leadTime =
      row.leadTimeDays === ""
        ? null
        : wholeNumber(row.leadTimeDays, 0, MAX_DAYS);
    if (row.leadTimeDays !== "" && leadTime === null) {
      rowErrors.leadTimeDays =
        "Enter a whole number of days, or leave this empty";
    }
    if (row.supplierSku.length > MAX_SKU_LENGTH) {
      rowErrors.supplierSku = "The SKU is too long";
    }

    if (Object.keys(rowErrors).length > 0) {
      errors[key] = rowErrors;
    } else if (packSize !== null) {
      parsed.push({
        key,
        inventoryItemId: `${ITEM_GID_PREFIX}${key}`,
        packSize,
        supplierSku: row.supplierSku === "" ? null : row.supplierSku,
        leadTimeOverrideDays: leadTime,
      });
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, values, errors, formError: null, saved: 0 };
  }

  if (!(await data.suppliers.get(supplierId))) {
    throw new NotFoundError("Supplier");
  }
  const links = new Map(
    (
      await data.supplierItems.listForItems(
        parsed.map((item) => item.inventoryItemId),
      )
    ).map((link) => [link.inventoryItemId, link]),
  );

  let saved = 0;
  for (const item of parsed) {
    const link = links.get(item.inventoryItemId);
    const untouched =
      link === undefined &&
      item.packSize === 1 &&
      item.supplierSku === null &&
      item.leadTimeOverrideDays === null;
    const unchanged =
      link !== undefined &&
      link.supplierId === supplierId &&
      link.packSize === item.packSize &&
      link.supplierSku === item.supplierSku &&
      link.leadTimeOverrideDays === item.leadTimeOverrideDays;
    if (untouched || unchanged) continue;
    try {
      await data.supplierItems.set({
        supplierId,
        inventoryItemId: item.inventoryItemId,
        packSize: item.packSize,
        supplierSku: item.supplierSku,
        leadTimeOverrideDays: item.leadTimeOverrideDays,
        keepSupplier: true,
      });
      saved += 1;
    } catch (error) {
      if (error instanceof ConflictError) {
        errors[item.key] = { row: error.message };
      } else if (error instanceof ValidationError) {
        errors[item.key] = { row: error.message };
      } else {
        throw error;
      }
    }
  }
  if (Object.keys(errors).length > 0) {
    return { ok: false, values, errors, formError: null, saved };
  }
  return { ok: true, saved };
}

export type MoveItemResult = { ok: true } | { ok: false; error: string };

/**
 * Moves an item that is saved for another supplier to this one, keeping its pack size, SKU
 * and lead time: the merchant's answer to "this item is linked to <other supplier>".
 * Field: `item` (the row key). Throws NotFoundError when the supplier is not in this shop.
 */
export async function moveSupplierItemFromForm(
  data: ShopData,
  supplierId: string,
  form: FormData,
): Promise<MoveItemResult> {
  const key = text(form, "item");
  if (!ITEM_KEY.test(key)) {
    return { ok: false, error: "Choose an item to move" };
  }
  if (!(await data.suppliers.get(supplierId))) {
    throw new NotFoundError("Supplier");
  }
  try {
    await data.supplierItems.move(`${ITEM_GID_PREFIX}${key}`, supplierId);
    return { ok: true };
  } catch (error) {
    // The supplier was just seen, so what is missing is the item's link: there is nothing to
    // move, and no link is made up for it.
    if (error instanceof NotFoundError) {
      return { ok: false, error: "This item is not saved for a supplier" };
    }
    if (error instanceof ConflictError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
