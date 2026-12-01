// Data access for the app's own tables.
//
// Every table is owned by one shop. Nothing outside this module should query those tables
// directly: `shopData(db, { shopId, actor })` returns the only read and write paths, and each of
// them filters by `shopId`. A row id from another shop therefore behaves exactly like an id that
// does not exist. Every write also stores an AuditEntry in the same transaction.

import type {
  Invoice,
  InvoiceLine,
  Prisma,
  PrismaClient,
  Shop,
  Supplier,
  SupplierItem,
} from "@prisma/client";
import { newStorageKey } from "./storage-key.ts";
import type { FileStorage } from "./file-storage.ts";
import { checkInvoiceFile, isInvoiceFileType } from "./invoice-file.ts";
import type { InvoiceFileType } from "./invoice-file.ts";

/** The row does not exist in this shop (or belongs to another shop: callers can't tell which). */
export class NotFoundError extends Error {
  constructor(what: string) {
    super(`${what} not found`);
    this.name = "NotFoundError";
  }
}

/** A value failed validation. `field` names the offending input. */
export class ValidationError extends Error {
  field: string;

  constructor(field: string, message: string) {
    super(message);
    this.name = "ValidationError";
    this.field = field;
  }
}

/** The write would break a uniqueness rule, e.g. two suppliers with the same name. */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

import { MAX_DAYS, MAX_PACK_SIZE, MAX_SKU_LENGTH } from "./limits.ts";

const MAX_NAME_LENGTH = 255;
const MAX_EMAIL_LENGTH = 254;
const ITEM_IDS_PER_QUERY = 500;
// A host name. Shopify has already authenticated the domain by the time it gets here, so this
// only guards the column against junk; it does not insist on *.myshopify.com because the app
// config allows a custom shop domain.
const SHOP_DOMAIN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/;
const MAX_DOMAIN_LENGTH = 255;
const INVENTORY_ITEM_GID = /^gid:\/\/shopify\/InventoryItem\/\d+$/;
const PURCHASE_ORDER_GID = /^gid:\/\/shopify\/InventoryPurchaseOrder\/\d+$/;
const INVOICES_LISTED = 200;
/** The CSV download's cap: far beyond a small store's invoices, but a bound on one read. */
export const MAX_INVOICES_EXPORTED = 10_000;

const MAX_INVOICE_LINES = 300;
const MAX_DECISION_NOTE = 1000;

export const INVOICE_STATUSES = [
  "uploaded",
  "read",
  "reviewed",
  "approved",
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** An invoice's file is deleted this many days after the invoice is approved. */
export const INVOICE_FILE_RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** Order checks written in one call: one page of checks, with room to spare. */
const MAX_ORDER_CHECKS_PER_WRITE = 100;
// Deliberately loose: catches typos, leaves real validation to the mail server.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeShopDomain(domain: string): string {
  const value = domain.trim().toLowerCase();
  if (value.length > MAX_DOMAIN_LENGTH || !SHOP_DOMAIN.test(value)) {
    throw new ValidationError("domain", "Expected a shop domain");
  }
  return value;
}

/**
 * The form in which supplier spellings are compared: Unicode-normalised, single-spaced, lower
 * case. "ACME  Trading " and "Acme Trading" are the same supplier.
 */
export function normalizeSupplierName(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

function cleanName(value: string, field: string): string {
  const name = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (name.length === 0) throw new ValidationError(field, "A name is required");
  if (name.length > MAX_NAME_LENGTH)
    throw new ValidationError(field, "The name is too long");
  return name;
}

function cleanEmail(value: string | null | undefined): string | null {
  const email = value?.trim() ?? "";
  if (email.length === 0) return null;
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL.test(email)) {
    throw new ValidationError("email", "Enter a valid email address");
  }
  return email;
}

function cleanSku(value: string | null | undefined): string | null {
  const sku = value?.trim() ?? "";
  if (sku.length === 0) return null;
  if (sku.length > MAX_SKU_LENGTH)
    throw new ValidationError("supplierSku", "The SKU is too long");
  return sku;
}

function cleanInt(
  value: number | null | undefined,
  field: string,
  min: number,
  max: number,
): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ValidationError(
      field,
      `Expected a whole number from ${min} to ${max}`,
    );
  }
  return value;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === "P2002"
  );
}

/**
 * Returns the Shop row for a store, creating it the first time the store is seen (install or
 * first authenticated request). Safe to call on every request and from concurrent requests.
 */
export async function ensureShop(
  db: PrismaClient,
  domain: string,
): Promise<Shop> {
  const normalized = normalizeShopDomain(domain);
  const existing = await db.shop.findUnique({ where: { domain: normalized } });
  if (existing) return existing;
  return db.shop.upsert({
    where: { domain: normalized },
    create: { domain: normalized },
    update: {},
  });
}

export interface DeletedShopData {
  /** False when there was nothing left to delete, e.g. a repeated webhook. */
  shopDeleted: boolean;
  sessionsDeleted: number;
}

/**
 * Deletes everything stored for a store: its uploaded files, its Shop row, every row that
 * belongs to it (the tables cascade from Shop) and its Shopify sessions. Used on uninstall and
 * on Shopify's `shop/redact` request. Safe to repeat.
 *
 * The files go first: if that fails, the rows are still there and the next delivery of the
 * webhook tries again. Deleting the rows first could leave files that nothing points at.
 */
export async function deleteShopData(
  db: PrismaClient,
  files: FileStorage,
  domain: string,
): Promise<DeletedShopData> {
  const normalized = normalizeShopDomain(domain);
  const shop = await db.shop.findUnique({
    where: { domain: normalized },
    select: { id: true },
  });
  if (shop) await files.deleteShop(shop.id);
  const [shops, sessions] = await db.$transaction([
    db.shop.deleteMany({ where: { domain: normalized } }),
    db.session.deleteMany({ where: { shop: normalized } }),
  ]);
  return { shopDeleted: shops.count > 0, sessionsDeleted: sessions.count };
}

/** When the store's current install began, or null if the app holds no Shop row for it. */
export async function shopInstalledAt(
  db: PrismaClient,
  domain: string,
): Promise<Date | null> {
  const shop = await db.shop.findUnique({
    where: { domain: normalizeShopDomain(domain) },
    select: { installedAt: true },
  });
  return shop?.installedAt ?? null;
}

export interface ShopScope {
  /** `Shop.id` of the store this request acts for. */
  shopId: string;
  /** Who is acting: "user:<Shopify user id>", "system" or "webhook:<topic>". */
  actor: string;
}

export interface SupplierInput {
  name: string;
  email?: string | null;
  leadTimeDays?: number | null;
}

export interface NewSupplierInput extends SupplierInput {
  /** Other spellings of the name to save with the supplier, e.g. as written on orders. */
  aliases?: string[];
}

export interface SupplierItemInput {
  supplierId: string;
  /** Shopify global ID: gid://shopify/InventoryItem/<number> */
  inventoryItemId: string;
  supplierSku?: string | null;
  packSize?: number | null;
  leadTimeOverrideDays?: number | null;
  /**
   * Set when the caller does not mean to move the item: if it is linked to a different
   * supplier it stays there and the call fails with a ConflictError.
   */
  keepSupplier?: boolean;
}

export interface InvoiceUpload {
  /** Shopify global ID: gid://shopify/InventoryPurchaseOrder/<number> */
  purchaseOrderId: string;
  /** The order's name, e.g. "#PO12", kept for the list. */
  purchaseOrderName: string;
  fileName: string;
  bytes: Uint8Array;
}

/** An invoice's values as read or corrected; strings as typed, amounts as decimal strings. */
export interface InvoiceValuesInput {
  header: {
    invoiceNo: string | null;
    invoiceDate: string | null;
    currency: string | null;
    subtotal: string | null;
    tax: string | null;
    shipping: string | null;
    total: string | null;
  };
  lines: {
    /** A stored line's ID, or null for a new line. */
    id: string | null;
    description: string | null;
    supplierSku: string | null;
    quantity: string | null;
    unitPrice: string | null;
    lineTotal: string | null;
    confidence: string | null;
  }[];
}

export interface InvoiceDecisionInput {
  flagKey: string;
  flagValues: string;
  decision: string;
  note: string | null;
}

export interface InvoiceFile {
  bytes: Uint8Array;
  fileName: string;
  fileType: InvoiceFileType;
}

export interface ShopDataOptions {
  /** Where invoice files are kept. Needed only by the invoice functions that touch files. */
  files?: FileStorage;
}

export interface AuditInput {
  /** "<entity>.<verb>", e.g. "invoice.approve". */
  action: string;
  entityType?: string;
  entityId?: string;
  before?: Prisma.InputJsonValue;
  after?: Prisma.InputJsonValue;
}

export interface AuditQuery {
  entityType?: string;
  entityId?: string;
  /** Newest first. Defaults to 50, capped at 200. */
  limit?: number;
}

function supplierSnapshot(supplier: Supplier): Prisma.InputJsonObject {
  return {
    name: supplier.name,
    email: supplier.email,
    leadTimeDays: supplier.leadTimeDays,
  };
}

function supplierItemSnapshot(item: SupplierItem): Prisma.InputJsonObject {
  return {
    supplierId: item.supplierId,
    inventoryItemId: item.inventoryItemId,
    supplierSku: item.supplierSku,
    packSize: item.packSize,
    leadTimeOverrideDays: item.leadTimeOverrideDays,
  };
}

function invoiceSnapshot(invoice: Invoice): Prisma.InputJsonObject {
  return {
    purchaseOrderId: invoice.purchaseOrderId,
    purchaseOrderName: invoice.purchaseOrderName,
    status: invoice.status,
    fileName: invoice.fileName,
    fileType: invoice.fileType,
    fileSize: invoice.fileSize,
  };
}

function valuesSnapshot(
  invoice: Invoice,
  lines: InvoiceLine[],
): Prisma.InputJsonObject {
  return {
    header: {
      invoiceNo: invoice.invoiceNo,
      invoiceDate: invoice.invoiceDate,
      currency: invoice.currency,
      subtotal: invoice.subtotal,
      tax: invoice.tax,
      shipping: invoice.shipping,
      total: invoice.total,
    },
    lines: lines.map((l) => ({
      id: l.id,
      description: l.description,
      supplierSku: l.supplierSku,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      lineTotal: l.lineTotal,
      confidence: l.confidence,
    })),
  };
}

function isInvoiceStatus(value: string): value is InvoiceStatus {
  return (INVOICE_STATUSES as readonly string[]).includes(value);
}

/** The moment before which an approval is old enough for its file to be deleted. */
export function invoiceFileCutoff(now: Date): Date {
  return new Date(now.getTime() - INVOICE_FILE_RETENTION_DAYS * DAY_MS);
}

export const ORDER_CHECK_STATES = ["waiting", "settled"] as const;
export type OrderCheckState = (typeof ORDER_CHECK_STATES)[number];

/** What the app found when it worked out a purchase order's receiving state. */
export interface OrderCheckInput {
  /** Shopify global ID: gid://shopify/InventoryPurchaseOrder/<number> */
  purchaseOrderId: string;
  state: OrderCheckState;
  name: string;
  supplierName: string | null;
  /** YYYY-MM-DD */
  date: string;
  totals: {
    ordered: number;
    accepted: number;
    rejected: number;
    inTransit: number;
  };
}

function checkOrderCheck(input: OrderCheckInput): void {
  const counts = Object.values(input.totals);
  if (
    !PURCHASE_ORDER_GID.test(input.purchaseOrderId) ||
    !(ORDER_CHECK_STATES as readonly string[]).includes(input.state) ||
    input.name.trim().length === 0 ||
    input.name.length > MAX_NAME_LENGTH ||
    (input.supplierName !== null &&
      input.supplierName.length > MAX_NAME_LENGTH) ||
    !ISO_DAY.test(input.date) ||
    counts.length !== 4 ||
    !counts.every((count) => Number.isSafeInteger(count) && count >= 0)
  ) {
    throw new ValidationError("orderCheck", "Invalid purchase order check");
  }
}

export type ShopData = ReturnType<typeof shopData>;

/**
 * Sorts by name the way the rest of the app does (`localeCompare`). The database sorts by
 * code point, which puts "Çınar" after "Z".
 */
function byName<T extends { name: string }>(rows: T[]): T[] {
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export function shopData(
  db: PrismaClient,
  scope: ShopScope,
  options: ShopDataOptions = {},
) {
  const { shopId, actor } = scope;
  if (!shopId)
    throw new ValidationError("shopId", "A shop is required for data access");
  if (!actor)
    throw new ValidationError("actor", "An actor is required for data access");

  function writeAudit(tx: Prisma.TransactionClient, entry: AuditInput) {
    return tx.auditEntry.create({
      data: {
        shopId,
        actor,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        before: entry.before,
        after: entry.after,
      },
    });
  }

  async function requireSupplier(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<Supplier> {
    const supplier = await tx.supplier.findFirst({ where: { id, shopId } });
    if (!supplier) throw new NotFoundError("Supplier");
    return supplier;
  }

  /** Runs `work` in a transaction and turns a uniqueness failure into a ConflictError. */
  async function write<T>(
    conflictMessage: string,
    work: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    try {
      return await db.$transaction(work);
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictError(conflictMessage);
      throw error;
    }
  }

  const suppliers = {
    /** By name, in the same order as the names found in Shopify ("Çınar" among the C's). */
    async list() {
      return byName(
        await db.supplier.findMany({
          where: { shopId },
        }),
      );
    },

    /** Like `list`, with every saved spelling of each supplier's name. */
    async listWithAliases() {
      return byName(
        await db.supplier.findMany({
          where: { shopId },
          include: { aliases: { orderBy: { name: "asc" } } },
        }),
      );
    },

    get(id: string) {
      return db.supplier.findFirst({
        where: { id, shopId },
        include: { aliases: { orderBy: { name: "asc" } } },
      });
    },

    /** Finds a supplier by any known spelling of its name (case and spacing are ignored). */
    async findByName(name: string): Promise<Supplier | null> {
      const alias = await db.supplierAlias.findFirst({
        where: { shopId, name: normalizeSupplierName(name) },
        include: { supplier: true },
      });
      return alias?.supplier ?? null;
    },

    async create(input: NewSupplierInput): Promise<Supplier> {
      const name = cleanName(input.name, "name");
      const ownAlias = normalizeSupplierName(name);
      const extraAliases = [
        ...new Set(
          (input.aliases ?? []).map((alias) =>
            normalizeSupplierName(cleanName(alias, "alias")),
          ),
        ),
      ]
        .filter((alias) => alias !== ownAlias)
        .sort();
      const email = cleanEmail(input.email);
      const leadTimeDays = cleanInt(
        input.leadTimeDays,
        "leadTimeDays",
        0,
        MAX_DAYS,
      );
      return write("A supplier with this name already exists", async (tx) => {
        const supplier = await tx.supplier.create({
          data: { shopId, name, email, leadTimeDays },
        });
        for (const alias of [ownAlias, ...extraAliases]) {
          await tx.supplierAlias.create({
            data: { shopId, supplierId: supplier.id, name: alias },
          });
        }
        await writeAudit(tx, {
          action: "supplier.create",
          entityType: "Supplier",
          entityId: supplier.id,
          after:
            extraAliases.length > 0
              ? { ...supplierSnapshot(supplier), aliases: extraAliases }
              : supplierSnapshot(supplier),
        });
        return supplier;
      });
    },

    /** Changes only the fields that are present in `patch`. */
    async update(id: string, patch: Partial<SupplierInput>): Promise<Supplier> {
      const data: Prisma.SupplierUpdateInput = {};
      if (patch.name !== undefined) data.name = cleanName(patch.name, "name");
      if (patch.email !== undefined) data.email = cleanEmail(patch.email);
      if (patch.leadTimeDays !== undefined) {
        data.leadTimeDays = cleanInt(
          patch.leadTimeDays,
          "leadTimeDays",
          0,
          MAX_DAYS,
        );
      }
      return write("A supplier with this name already exists", async (tx) => {
        const before = await requireSupplier(tx, id);
        const unchanged =
          (data.name === undefined || data.name === before.name) &&
          (data.email === undefined || data.email === before.email) &&
          (data.leadTimeDays === undefined ||
            data.leadTimeDays === before.leadTimeDays);
        if (unchanged) return before; // nothing to write, nothing to audit
        const supplier = await tx.supplier.update({
          where: { id, shopId },
          data,
        });
        const oldAlias = normalizeSupplierName(before.name);
        const alias = normalizeSupplierName(supplier.name);
        if (alias !== oldAlias) {
          // The alias that mirrors the name follows the rename, so the old name is free again.
          // Spellings added with addAlias stay. To keep matching the old name, add it as one.
          const taken = await tx.supplierAlias.findFirst({
            where: { shopId, name: alias },
          });
          if (taken && taken.supplierId !== id) {
            throw new ConflictError("A supplier with this name already exists");
          }
          await tx.supplierAlias.deleteMany({
            where: { shopId, supplierId: id, name: oldAlias },
          });
          if (!taken) {
            await tx.supplierAlias.create({
              data: { shopId, supplierId: id, name: alias },
            });
          }
        }
        await writeAudit(tx, {
          action: "supplier.update",
          entityType: "Supplier",
          entityId: id,
          before: supplierSnapshot(before),
          after: supplierSnapshot(supplier),
        });
        return supplier;
      });
    },

    /** Records another spelling of the supplier's name. Adding a known spelling is a no-op. */
    async addAlias(id: string, name: string): Promise<void> {
      const alias = normalizeSupplierName(cleanName(name, "alias"));
      return write("Another supplier already uses this name", async (tx) => {
        await requireSupplier(tx, id);
        const taken = await tx.supplierAlias.findFirst({
          where: { shopId, name: alias },
        });
        if (taken?.supplierId === id) return;
        if (taken)
          throw new ConflictError("Another supplier already uses this name");
        await tx.supplierAlias.create({
          data: { shopId, supplierId: id, name: alias },
        });
        await writeAudit(tx, {
          action: "supplier.alias.add",
          entityType: "Supplier",
          entityId: id,
          after: { alias },
        });
      });
    },

    /**
     * Records several spellings at once, all or none. Known spellings of this supplier are
     * skipped; one that belongs to another supplier fails the whole call.
     */
    async addAliases(id: string, names: string[]): Promise<void> {
      const aliases = [
        ...new Set(
          names.map((name) => normalizeSupplierName(cleanName(name, "alias"))),
        ),
      ].sort();
      return write("Another supplier already uses this name", async (tx) => {
        await requireSupplier(tx, id);
        const added: string[] = [];
        for (const alias of aliases) {
          const taken = await tx.supplierAlias.findFirst({
            where: { shopId, name: alias },
          });
          if (taken?.supplierId === id) continue;
          if (taken)
            throw new ConflictError("Another supplier already uses this name");
          await tx.supplierAlias.create({
            data: { shopId, supplierId: id, name: alias },
          });
          added.push(alias);
        }
        if (added.length === 0) return; // nothing to write, nothing to audit
        await writeAudit(tx, {
          action: "supplier.alias.add",
          entityType: "Supplier",
          entityId: id,
          after: { aliases: added },
        });
      });
    },

    /** Forgets a spelling. The alias that mirrors the supplier's own name can't be removed. */
    async removeAlias(id: string, name: string): Promise<void> {
      const alias = normalizeSupplierName(name);
      return write("The alias could not be removed", async (tx) => {
        const supplier = await requireSupplier(tx, id);
        if (alias === normalizeSupplierName(supplier.name)) {
          throw new ValidationError(
            "alias",
            "The supplier's own name can't be removed; rename the supplier instead",
          );
        }
        const { count } = await tx.supplierAlias.deleteMany({
          where: { shopId, supplierId: id, name: alias },
        });
        if (count === 0) throw new NotFoundError("Alias");
        await writeAudit(tx, {
          action: "supplier.alias.remove",
          entityType: "Supplier",
          entityId: id,
          before: { alias },
        });
      });
    },

    /**
     * Removes the supplier together with its aliases and item links. The audit entry keeps a
     * snapshot of all three, because the cascade leaves no other record of them.
     */
    remove(id: string): Promise<void> {
      return write("The supplier could not be removed", async (tx) => {
        const before = await requireSupplier(tx, id);
        const aliases = await tx.supplierAlias.findMany({
          where: { shopId, supplierId: id },
          orderBy: { name: "asc" },
        });
        const items = await tx.supplierItem.findMany({
          where: { shopId, supplierId: id },
          orderBy: { inventoryItemId: "asc" },
        });
        await tx.supplier.delete({ where: { id, shopId } });
        await writeAudit(tx, {
          action: "supplier.delete",
          entityType: "Supplier",
          entityId: id,
          before: {
            ...supplierSnapshot(before),
            aliases: aliases.map((row) => row.name),
            items: items.map(supplierItemSnapshot),
          },
        });
      });
    },
  };

  const supplierItems = {
    countForSupplier(supplierId: string): Promise<number> {
      return db.supplierItem.count({ where: { shopId, supplierId } });
    },

    listForSupplier(supplierId: string) {
      return db.supplierItem.findMany({
        where: { shopId, supplierId },
        orderBy: { inventoryItemId: "asc" },
      });
    },

    /** Every item link of the shop, with its supplier's name and lead time. */
    listAll() {
      return db.supplierItem.findMany({
        where: { shopId },
        include: { supplier: { select: { id: true, name: true, leadTimeDays: true } } },
        orderBy: { inventoryItemId: "asc" },
      });
    },

    getByInventoryItem(inventoryItemId: string) {
      return db.supplierItem.findFirst({ where: { shopId, inventoryItemId } });
    },

    /** The links of the given inventory items, whichever supplier they point at. */
    async listForItems(
      inventoryItemIds: readonly string[],
    ): Promise<SupplierItem[]> {
      const ids = [...new Set(inventoryItemIds)];
      const links: SupplierItem[] = [];
      // Batches stay well under SQLite's limit on bound parameters.
      for (let start = 0; start < ids.length; start += ITEM_IDS_PER_QUERY) {
        links.push(
          ...(await db.supplierItem.findMany({
            where: {
              shopId,
              inventoryItemId: {
                in: ids.slice(start, start + ITEM_IDS_PER_QUERY),
              },
            },
          })),
        );
      }
      return links;
    },

    /**
     * Links an inventory item to a supplier, or updates the link if the item already has one.
     * An item has one supplier, so linking it to a different supplier moves it, unless
     * `keepSupplier` is set: then that is a ConflictError. On an existing link, a field left
     * out of `input` keeps its value; `null` resets it (pack size to 1).
     */
    async set(input: SupplierItemInput): Promise<SupplierItem> {
      if (!INVENTORY_ITEM_GID.test(input.inventoryItemId)) {
        throw new ValidationError(
          "inventoryItemId",
          "Expected a Shopify InventoryItem ID",
        );
      }
      const values = {
        supplierId: input.supplierId,
        supplierSku:
          input.supplierSku === undefined
            ? undefined
            : cleanSku(input.supplierSku),
        packSize:
          input.packSize === undefined
            ? undefined
            : (cleanInt(input.packSize, "packSize", 1, MAX_PACK_SIZE) ?? 1),
        leadTimeOverrideDays:
          input.leadTimeOverrideDays === undefined
            ? undefined
            : cleanInt(
                input.leadTimeOverrideDays,
                "leadTimeOverrideDays",
                0,
                MAX_DAYS,
              ),
      };
      return write("This item is already linked to a supplier", async (tx) => {
        // The composite foreign key would also reject another shop's supplier; checking here
        // gives the caller the same NotFoundError as any other missing row.
        await requireSupplier(tx, input.supplierId);
        const before = await tx.supplierItem.findFirst({
          where: { shopId, inventoryItemId: input.inventoryItemId },
        });
        if (
          input.keepSupplier &&
          before !== null &&
          before.supplierId !== input.supplierId
        ) {
          throw new ConflictError("This item is linked to another supplier");
        }
        const unchanged =
          before !== null &&
          values.supplierId === before.supplierId &&
          (values.supplierSku === undefined ||
            values.supplierSku === before.supplierSku) &&
          (values.packSize === undefined ||
            values.packSize === before.packSize) &&
          (values.leadTimeOverrideDays === undefined ||
            values.leadTimeOverrideDays === before.leadTimeOverrideDays);
        if (unchanged) return before; // nothing to write, nothing to audit
        const item = before
          ? await tx.supplierItem.update({
              where: { id: before.id, shopId },
              data: values,
            })
          : await tx.supplierItem.create({
              data: {
                shopId,
                inventoryItemId: input.inventoryItemId,
                ...values,
              },
            });
        await writeAudit(tx, {
          action: before ? "supplierItem.update" : "supplierItem.create",
          entityType: "SupplierItem",
          entityId: item.id,
          before: before ? supplierItemSnapshot(before) : undefined,
          after: supplierItemSnapshot(item),
        });
        return item;
      });
    },

    /**
     * Moves an item that already has a supplier to another one, keeping its pack size, SKU and
     * lead time. Throws NotFoundError when the item has no link to move, or the supplier is
     * not in this shop. Moving an item to the supplier it already has writes nothing.
     */
    move(inventoryItemId: string, supplierId: string): Promise<SupplierItem> {
      return write("The item could not be moved", async (tx) => {
        await requireSupplier(tx, supplierId);
        const before = await tx.supplierItem.findFirst({
          where: { shopId, inventoryItemId },
        });
        if (!before) throw new NotFoundError("Supplier item");
        if (before.supplierId === supplierId) return before;
        const item = await tx.supplierItem.update({
          where: { id: before.id, shopId },
          data: { supplierId },
        });
        await writeAudit(tx, {
          action: "supplierItem.update",
          entityType: "SupplierItem",
          entityId: item.id,
          before: supplierItemSnapshot(before),
          after: supplierItemSnapshot(item),
        });
        return item;
      });
    },

    remove(inventoryItemId: string): Promise<void> {
      return write("The item link could not be removed", async (tx) => {
        const before = await tx.supplierItem.findFirst({
          where: { shopId, inventoryItemId },
        });
        if (!before) throw new NotFoundError("Supplier item");
        await tx.supplierItem.delete({ where: { id: before.id, shopId } });
        await writeAudit(tx, {
          action: "supplierItem.delete",
          entityType: "SupplierItem",
          entityId: before.id,
          before: supplierItemSnapshot(before),
        });
      });
    },
  };

  function fileStorage(): FileStorage {
    if (!options.files) throw new Error("No file storage was configured");
    return options.files;
  }

  async function requireInvoice(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<Invoice> {
    const invoice = await tx.invoice.findFirst({ where: { id, shopId } });
    if (!invoice) throw new NotFoundError("Invoice");
    return invoice;
  }

  const invoices = {
    /** Newest first, at most INVOICES_LISTED. */
    list() {
      return db.invoice.findMany({
        where: { shopId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: INVOICES_LISTED,
      });
    },

    /** Every invoice for the CSV download, newest first, at most MAX_INVOICES_EXPORTED. */
    listForExport() {
      return db.invoice.findMany({
        where: { shopId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: MAX_INVOICES_EXPORTED,
      });
    },

    get(id: string) {
      return db.invoice.findFirst({
        where: { id, shopId },
        include: {
          lines: { orderBy: { position: "asc" } },
          decisions: true,
        },
      });
    },

    /**
     * Replaces the invoice's read values and lines: the reader's output ("invoice.read") or the
     * merchant's corrections ("invoice.correct"). Lines keep their IDs, so decisions stay tied
     * to them; a line ID that isn't one of this invoice's lines is rejected. An uploaded invoice
     * becomes "read". An approved invoice can't change.
     */
    async saveValues(
      id: string,
      values: InvoiceValuesInput,
      action: "invoice.read" | "invoice.correct",
    ): Promise<void> {
      if (values.lines.length > MAX_INVOICE_LINES) {
        throw new ValidationError("lines", "Too many invoice lines");
      }
      await write("The invoice could not be saved", async (tx) => {
        const before = await requireInvoice(tx, id);
        if (before.status === "approved") {
          throw new ValidationError(
            "invoice",
            "An approved invoice can't be changed",
          );
        }
        // Reading the file again would replace the merchant's corrections and drop their
        // decisions, so the reader's output is saved only once (a stale tab or a double submit).
        if (action === "invoice.read" && before.status !== "uploaded") {
          throw new ValidationError(
            "invoice",
            "The invoice was already read. Correct its values below.",
          );
        }
        const stored = await tx.invoiceLine.findMany({
          where: { invoiceId: id, shopId },
          orderBy: { position: "asc" },
        });
        const storedIds = new Set(stored.map((l) => l.id));
        const kept = new Set<string>();
        for (const line of values.lines) {
          if (line.id === null) continue;
          if (!storedIds.has(line.id) || kept.has(line.id)) {
            throw new ValidationError("lines", "Unknown invoice line");
          }
          kept.add(line.id);
        }
        const h = values.header;
        await tx.invoice.update({
          where: { id, shopId },
          data: {
            invoiceNo: h.invoiceNo,
            invoiceDate: h.invoiceDate,
            currency: h.currency,
            subtotal: h.subtotal,
            tax: h.tax,
            shipping: h.shipping,
            total: h.total,
            status: before.status === "uploaded" ? "read" : before.status,
          },
        });
        // Positions are unique per invoice, so the old rows go before the new order is written.
        await tx.invoiceLine.deleteMany({ where: { invoiceId: id, shopId } });
        await tx.invoiceLine.createMany({
          data: values.lines.map((line, position) => ({
            ...(line.id === null ? {} : { id: line.id }),
            shopId,
            invoiceId: id,
            position,
            description: line.description,
            supplierSku: line.supplierSku,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            lineTotal: line.lineTotal,
            confidence: line.confidence,
          })),
        });
        // Decisions on removed lines go with them; the others stay, and count only while
        // their difference still shows the same numbers.
        for (const line of stored) {
          if (kept.has(line.id)) continue;
          await tx.invoiceDecision.deleteMany({
            where: { invoiceId: id, shopId, flagKey: { startsWith: `${line.id}:` } },
          });
        }
        await writeAudit(tx, {
          action,
          entityType: "Invoice",
          entityId: id,
          before: valuesSnapshot(before, stored),
          after: {
            header: { ...h },
            lines: values.lines.map((l) => ({ ...l })),
          },
        });
      });
    },

    /**
     * Records the merchant's decision on one difference: accept it, or dispute it with a note.
     * `flagValues` are the numbers the difference showed, so a later correction reopens it.
     */
    async decide(id: string, input: InvoiceDecisionInput): Promise<void> {
      if (input.decision !== "accept" && input.decision !== "dispute") {
        throw new ValidationError("decision", "Choose accept or dispute");
      }
      const note = input.note?.trim() || null;
      if (input.decision === "dispute" && note === null) {
        throw new ValidationError("note", "Add a note saying what you dispute");
      }
      if (note !== null && note.length > MAX_DECISION_NOTE) {
        throw new ValidationError("note", "The note is too long");
      }
      if (input.flagKey === "" || input.flagKey.length > 200) {
        throw new ValidationError("flagKey", "Unknown difference");
      }
      await write("The decision could not be saved", async (tx) => {
        const invoice = await requireInvoice(tx, id);
        if (invoice.status === "approved") {
          throw new ValidationError(
            "invoice",
            "An approved invoice can't be changed",
          );
        }
        const before = await tx.invoiceDecision.findFirst({
          where: { invoiceId: id, shopId, flagKey: input.flagKey },
        });
        const data = {
          flagValues: input.flagValues,
          decision: input.decision,
          note,
        };
        if (before) {
          await tx.invoiceDecision.update({
            where: { id: before.id, shopId },
            data,
          });
        } else {
          await tx.invoiceDecision.create({
            data: { shopId, invoiceId: id, flagKey: input.flagKey, ...data },
          });
        }
        await writeAudit(tx, {
          action: "invoice.decision",
          entityType: "Invoice",
          entityId: id,
          before: before
            ? { flagKey: before.flagKey, decision: before.decision, note: before.note }
            : undefined,
          after: { flagKey: input.flagKey, ...data },
        });
      });
    },

    /**
     * Checks the file (type from its bytes, size), stores it and records the invoice with
     * status "uploaded". If the row can't be written, the stored file is removed again.
     */
    async upload(input: InvoiceUpload): Promise<Invoice> {
      if (!PURCHASE_ORDER_GID.test(input.purchaseOrderId)) {
        throw new ValidationError("purchaseOrderId", "Choose a purchase order");
      }
      const purchaseOrderName = cleanName(
        input.purchaseOrderName,
        "purchaseOrderId",
      );
      const check = checkInvoiceFile(input.fileName, input.bytes);
      if (!check.ok) throw new ValidationError("file", check.error);
      const files = fileStorage();
      const storageKey = newStorageKey(shopId);
      await files.put(storageKey, input.bytes);
      try {
        return await write("The invoice could not be saved", async (tx) => {
          const invoice = await tx.invoice.create({
            data: {
              shopId,
              purchaseOrderId: input.purchaseOrderId,
              purchaseOrderName,
              fileName: check.fileName,
              fileType: check.type,
              fileSize: check.size,
              storageKey,
            },
          });
          await writeAudit(tx, {
            action: "invoice.upload",
            entityType: "Invoice",
            entityId: invoice.id,
            after: invoiceSnapshot(invoice),
          });
          return invoice;
        });
      } catch (error) {
        await files.delete(storageKey).catch(() => false);
        throw error;
      }
    },

    /**
     * The invoice's file, for reading it into lines. Every call is audited. Throws
     * NotFoundError when the invoice is not in this shop or its file was deleted.
     */
    async readFile(id: string): Promise<InvoiceFile> {
      const invoice = await requireInvoice(db, id);
      if (invoice.storageKey === null) throw new NotFoundError("Invoice file");
      const bytes = await fileStorage().get(invoice.storageKey);
      if (bytes === null) throw new NotFoundError("Invoice file");
      await writeAudit(db, {
        action: "invoice.file.read",
        entityType: "Invoice",
        entityId: invoice.id,
      });
      if (!isInvoiceFileType(invoice.fileType)) {
        throw new Error(`Invoice ${invoice.id} has an unknown file type`);
      }
      return { bytes, fileName: invoice.fileName, fileType: invoice.fileType };
    },

    /**
     * Approves an invoice that was read: stamps who approved it and when (which starts the
     * file's retention period) and writes the decisions' summary to the audit log. After this
     * the invoice can't be changed or deleted. The caller checks that every difference has a
     * decision (invoice-approve.ts).
     */
    async approve(
      id: string,
      summary: Prisma.InputJsonValue,
      now: Date = new Date(),
    ): Promise<Invoice> {
      return write("The invoice could not be approved", async (tx) => {
        const before = await requireInvoice(tx, id);
        if (before.status !== "read" && before.status !== "reviewed") {
          throw new ValidationError(
            "status",
            before.status === "approved"
              ? "This invoice is already approved"
              : "Read the invoice first",
          );
        }
        const invoice = await tx.invoice.update({
          where: { id, shopId },
          data: { status: "approved", approvedAt: now, approvedBy: actor },
        });
        await writeAudit(tx, {
          action: "invoice.approve",
          entityType: "Invoice",
          entityId: id,
          before: { status: before.status },
          after: { status: invoice.status, approvedAt: now.toISOString(), summary },
        });
        return invoice;
      });
    },

    /**
     * Records writing an approved invoice's accepted prices to Shopify as unit costs: what was
     * updated, skipped and refused. `complete` stamps `costsUpdatedAt`, which ends the step; an
     * attempt with refusals is still audited and can be retried.
     */
    async recordCostUpdate(
      id: string,
      summary: Prisma.InputJsonValue,
      complete: boolean,
      now: Date = new Date(),
    ): Promise<Invoice> {
      return write("The cost update could not be recorded", async (tx) => {
        const before = await requireInvoice(tx, id);
        if (before.status !== "approved") {
          throw new ValidationError("status", "Approve the invoice before updating costs");
        }
        if (before.costsUpdatedAt) {
          throw new ValidationError("status", "The costs from this invoice were already updated");
        }
        const invoice = complete
          ? await tx.invoice.update({ where: { id, shopId }, data: { costsUpdatedAt: now } })
          : before;
        await writeAudit(tx, {
          action: "invoice.update_costs",
          entityType: "Invoice",
          entityId: id,
          after: { complete, at: now.toISOString(), summary },
        });
        return invoice;
      });
    },

    /** Invoices not approved yet, oldest first, for the home page; at most `limit`. */
    async listWaiting(limit: number) {
      const where = { shopId, status: { in: ["uploaded", "read", "reviewed"] } };
      const [invoices, total] = await Promise.all([
        db.invoice.findMany({
          where,
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: limit,
          select: { id: true, status: true, purchaseOrderName: true, fileName: true, createdAt: true },
        }),
        db.invoice.count({ where }),
      ]);
      return { invoices, total };
    },

    /**
     * Moves the invoice to another status. Approval stamps `approvedAt`, which starts the
     * file's retention period; leaving "approved" clears it.
     */
    async setStatus(
      id: string,
      status: string,
      now: Date = new Date(),
    ): Promise<Invoice> {
      if (!isInvoiceStatus(status)) {
        throw new ValidationError("status", "Unknown invoice status");
      }
      return write("The invoice could not be updated", async (tx) => {
        const before = await requireInvoice(tx, id);
        if (before.status === status) return before;
        const invoice = await tx.invoice.update({
          where: { id, shopId },
          data: { status, approvedAt: status === "approved" ? now : null },
        });
        await writeAudit(tx, {
          action: "invoice.status",
          entityType: "Invoice",
          entityId: id,
          before: { status: before.status },
          after: { status: invoice.status },
        });
        return invoice;
      });
    },

    /**
     * Deletes an invoice that was not approved yet (a wrong upload), its lines and its file.
     * An approved invoice is the record of a cost change and stays. The file goes first, so a
     * failure never leaves a file that no row points at.
     */
    async remove(id: string): Promise<void> {
      const invoice = await requireInvoice(db, id);
      if (invoice.status === "approved") {
        throw new ValidationError(
          "invoice",
          "An approved invoice can't be deleted",
        );
      }
      if (invoice.storageKey !== null) {
        await fileStorage().delete(invoice.storageKey);
      }
      await write("The invoice could not be deleted", async (tx) => {
        const current = await requireInvoice(tx, id);
        if (current.status === "approved") {
          throw new ValidationError(
            "invoice",
            "An approved invoice can't be deleted",
          );
        }
        await tx.invoice.delete({ where: { id, shopId } });
        await writeAudit(tx, {
          action: "invoice.delete",
          entityType: "Invoice",
          entityId: id,
          before: invoiceSnapshot(current),
        });
      });
    },

    /**
     * Deletes the files of invoices approved more than INVOICE_FILE_RETENTION_DAYS ago. The
     * rows and their lines stay. Returns how many files were deleted.
     */
    async deleteExpiredFiles(now: Date = new Date()): Promise<number> {
      const files = fileStorage();
      const expired = await db.invoice.findMany({
        where: {
          shopId,
          status: "approved",
          approvedAt: { lte: invoiceFileCutoff(now) },
          storageKey: { not: null },
        },
        orderBy: { approvedAt: "asc" },
      });
      let deleted = 0;
      for (const invoice of expired) {
        if (invoice.storageKey === null) continue;
        await files.delete(invoice.storageKey);
        const recorded = await write(
          "The invoice file could not be deleted",
          async (tx) => {
            // The hourly sweep and a page load can both get here; only one records it.
            const { count } = await tx.invoice.updateMany({
              where: { id: invoice.id, shopId, storageKey: invoice.storageKey },
              data: { storageKey: null, fileDeletedAt: now },
            });
            if (count === 0) return false;
            await writeAudit(tx, {
              action: "invoice.file.delete",
              entityType: "Invoice",
              entityId: invoice.id,
              before: { fileName: invoice.fileName },
              after: { reason: "retention" },
            });
            return true;
          },
        );
        if (recorded) deleted += 1;
      }
      return deleted;
    },
  };

  // Receiving states worked out from Shopify (see PurchaseOrderCheck in the schema). Derived
  // data, so these writes have no audit entries.
  const orderChecks = {
    list() {
      return db.purchaseOrderCheck.findMany({
        where: { shopId },
        orderBy: [{ checkedAt: "asc" }, { purchaseOrderId: "asc" }],
      });
    },

    /** Saves the latest check of each order, replacing the one before. All or nothing. */
    async record(checks: readonly OrderCheckInput[], now: Date = new Date()) {
      if (checks.length > MAX_ORDER_CHECKS_PER_WRITE) {
        throw new ValidationError("orderCheck", "Too many checks at once");
      }
      checks.forEach(checkOrderCheck);
      if (checks.length === 0) return;
      const save = () =>
        db.$transaction(
          checks.map((check) => {
            const values = {
              state: check.state,
              name: check.name.trim(),
              supplierName: check.supplierName,
              date: check.date,
              ...check.totals,
              checkedAt: now,
            };
            return db.purchaseOrderCheck.upsert({
              where: {
                shopId_purchaseOrderId: {
                  shopId,
                  purchaseOrderId: check.purchaseOrderId,
                },
              },
              create: {
                shopId,
                purchaseOrderId: check.purchaseOrderId,
                ...values,
              },
              update: values,
            });
          }),
        );
      try {
        await save();
      } catch (error) {
        // Two page loads can create the same order's row at once; the second one then
        // updates it.
        if (!isUniqueViolation(error)) throw error;
        await save();
      }
    },

    /** Drops what is remembered about these orders, e.g. ones deleted or back to draft. */
    async forget(purchaseOrderIds: readonly string[]): Promise<number> {
      if (purchaseOrderIds.length === 0) return 0;
      const { count } = await db.purchaseOrderCheck.deleteMany({
        where: { shopId, purchaseOrderId: { in: [...purchaseOrderIds] } },
      });
      return count;
    },
  };

  const audit = {
    /**
     * For writes made outside this module, e.g. a change sent to Shopify after an approval.
     * Pass the caller's transaction as `tx` so the entry commits or rolls back with the write
     * it describes.
     */
    async record(entry: AuditInput, tx: Prisma.TransactionClient = db) {
      if (entry.action.trim().length === 0) {
        throw new ValidationError("action", "An audit entry needs an action");
      }
      return writeAudit(tx, entry);
    },

    list(query: AuditQuery = {}) {
      const requested =
        query.limit !== undefined && Number.isFinite(query.limit)
          ? Math.trunc(query.limit)
          : 50;
      const limit = Math.min(Math.max(requested, 1), 200);
      return db.auditEntry.findMany({
        where: {
          shopId,
          entityType: query.entityType,
          entityId: query.entityId,
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
      });
    },
  };

  return { shopId, actor, suppliers, supplierItems, invoices, orderChecks, audit };
}

/**
 * Runs the file retention rule for every shop: finds the shops that have an invoice file past
 * its retention period, then deletes those files through each shop's own data access, as
 * the "system" actor. Returns how many files were deleted.
 */
export async function purgeExpiredInvoiceFiles(
  db: PrismaClient,
  files: FileStorage,
  now: Date = new Date(),
): Promise<number> {
  const shops = await db.invoice.findMany({
    where: {
      status: "approved",
      approvedAt: { lte: invoiceFileCutoff(now) },
      storageKey: { not: null },
    },
    distinct: ["shopId"],
    select: { shopId: true },
  });
  let deleted = 0;
  for (const { shopId } of shops) {
    deleted += await shopData(
      db,
      { shopId, actor: "system" },
      { files },
    ).invoices.deleteExpiredFiles(now);
  }
  return deleted;
}
