// Data access for the app's own tables.
//
// Every table is owned by one shop. Nothing outside this module should query those tables
// directly: `shopData(db, { shopId, actor })` returns the only read and write paths, and each of
// them filters by `shopId`. A row id from another shop therefore behaves exactly like an id that
// does not exist. Every write also stores an AuditEntry in the same transaction.

import type {
  Prisma,
  PrismaClient,
  Shop,
  Supplier,
  SupplierItem,
} from "@prisma/client";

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
 * Deletes everything stored for a store: its Shop row, every row that belongs to it (the
 * tables cascade from Shop) and its Shopify sessions. Used on uninstall and on Shopify's
 * `shop/redact` request. Safe to repeat.
 */
export async function deleteShopData(
  db: PrismaClient,
  domain: string,
): Promise<DeletedShopData> {
  const normalized = normalizeShopDomain(domain);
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
export function shopData(db: PrismaClient, scope: ShopScope) {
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

  return { shopId, actor, suppliers, supplierItems, orderChecks, audit };
}
