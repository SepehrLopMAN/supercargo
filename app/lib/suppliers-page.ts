// Data and form handling for the suppliers pages.
//
// Saved suppliers come from our own tables. Supplier names also exist in Shopify in two
// free-text places, the product vendor field and the supplier name on purchase orders; those
// are matched against the saved suppliers and the rest are offered as suggestions.

import { readFromShopify } from "./load-problem.ts";
import type { LoadProblem, ReportLoadFailure } from "./load-problem.ts";
import {
  ConflictError,
  ValidationError,
  normalizeSupplierName,
} from "./shop-data.ts";
import type { ShopData } from "./shop-data.ts";
import { matchNames } from "./supplier-names.ts";
import type { NameSighting, NameSource } from "./supplier-names.ts";

export interface SavedSupplier {
  id: string;
  name: string;
  email: string | null;
  leadTimeDays: number | null;
  aliases: { name: string }[];
}

export interface SupplierRow {
  id: string;
  name: string;
  email: string | null;
  leadTimeDays: number | null;
  /** Where Shopify mentions this supplier; empty when it only exists in the app. */
  sources: NameSource[];
  /** Spellings seen in Shopify that differ from the saved name. */
  alsoWrittenAs: string[];
}

export interface SuggestionRow {
  name: string;
  /** Other spellings of the same name seen in Shopify. Saved with the supplier when added. */
  otherSpellings: string[];
  sources: NameSource[];
  /** Saved suppliers this might be a variant of, when that could not be decided. */
  similarTo: { id: string; name: string }[];
}

export interface SuppliersPage {
  suppliers: SupplierRow[];
  missingEmail: number;
  suggestions: SuggestionRow[];
  /**
   * Set when one or both lists of names could not be read from Shopify. Saved suppliers are
   * still listed, and so is whatever the other list gave; `sources` on a row is then
   * incomplete and must not be read as "not in Shopify".
   */
  shopifyProblem: LoadProblem | null;
}

export interface SupplierSources {
  listSuppliers: () => Promise<SavedSupplier[]>;
  listVendors: () => Promise<string[]>;
  /** The supplier name of every purchase order that has one (repeats allowed). */
  listOrderSupplierNames: () => Promise<string[]>;
  /** The store's own name, or null when it has none. See `withoutShopName`. */
  getShopName: () => Promise<string | null>;
  /** Told about a Shopify failure before it becomes `shopifyProblem`. */
  reportFailure?: ReportLoadFailure;
}

/** The one rule for "this supplier has no email address", shared by every page that flags it. */
export function lacksEmail(supplier: { email: string | null }): boolean {
  return supplier.email === null || supplier.email.trim() === "";
}

/**
 * The vendor names without the store's own name.
 *
 * Shopify writes the store's name into the vendor field of a product saved without a vendor,
 * so nearly every store has its own name among its vendors without being its own supplier.
 * Only that exact name is dropped (case and spacing ignored): "Acme Ltd" stays when the store
 * is called "Acme", because nobody but the merchant typed it. Purchase order names are never
 * touched, for the same reason. And when the merchant has saved the name as a supplier or as
 * one of a supplier's spellings, it is theirs and stays.
 */
export function withoutShopName(
  vendors: readonly string[],
  shopName: string | null,
  saved: readonly Pick<SavedSupplier, "name" | "aliases">[],
): string[] {
  if (shopName === null) return [...vendors];
  const own = normalizeSupplierName(shopName);
  const savedByMerchant = saved.some(
    (supplier) =>
      normalizeSupplierName(supplier.name) === own ||
      supplier.aliases.some(
        (alias) => normalizeSupplierName(alias.name) === own,
      ),
  );
  if (savedByMerchant) return [...vendors];
  return vendors.filter((vendor) => normalizeSupplierName(vendor) !== own);
}

/**
 * Every supplier name Shopify mentions, with where: the vendor names (without the store's
 * own, see `withoutShopName`) and the supplier name of each purchase order. The one list every
 * page hands to `matchNames`, so they all agree on which spelling belongs to which supplier.
 */
export function shopifySightings(
  vendors: readonly string[],
  orderSupplierNames: readonly string[],
  shopName: string | null,
  saved: readonly Pick<SavedSupplier, "name" | "aliases">[],
): NameSighting[] {
  return [
    ...withoutShopName(vendors, shopName, saved).map((name) => ({
      name,
      source: "vendor" as const,
    })),
    ...orderSupplierNames.map((name) => ({
      name,
      source: "purchase_order" as const,
    })),
  ];
}

/**
 * Loads the suppliers page. The four reads run side by side. A Shopify API failure hides
 * neither the saved suppliers nor the names from the list that could be read:
 * `shopifyProblem` says what went wrong. Anything else is rethrown.
 *
 * The store's own name is taken out of the vendor names (`withoutShopName`). When the name
 * could not be read, nothing is taken out: the failure is reported but is not a problem for
 * the merchant, since both lists are complete.
 */
export async function loadSuppliersPage(
  sources: SupplierSources,
): Promise<SuppliersPage> {
  const [saved, vendors, orderNames, shopName] = await Promise.all([
    sources.listSuppliers(),
    readFromShopify(
      "product vendors",
      sources.listVendors,
      sources.reportFailure,
    ),
    readFromShopify(
      "purchase order supplier names",
      sources.listOrderSupplierNames,
      sources.reportFailure,
    ),
    readFromShopify("shop name", sources.getShopName, sources.reportFailure),
  ]);

  const sightings = shopifySightings(
    vendors.ok ? vendors.value : [],
    orderNames.ok ? orderNames.value : [],
    shopName.ok ? shopName.value : null,
    saved,
  );
  const shopifyProblem = !vendors.ok
    ? vendors.problem
    : !orderNames.ok
      ? orderNames.problem
      : null;

  const { matched, unmatched } = matchNames(
    sightings,
    saved.map((supplier) => ({
      id: supplier.id,
      name: supplier.name,
      aliases: supplier.aliases.map((alias) => alias.name),
    })),
  );
  const nameById = new Map(
    saved.map((supplier) => [supplier.id, supplier.name]),
  );

  const suppliers = saved.map((supplier) => {
    const seen = matched.get(supplier.id);
    return {
      id: supplier.id,
      name: supplier.name,
      email: supplier.email,
      leadTimeDays: supplier.leadTimeDays,
      sources: seen?.sources ?? [],
      // A spelling that differs only in case or spacing is not worth showing.
      alsoWrittenAs: (seen?.spellings ?? []).filter(
        (spelling) =>
          normalizeSupplierName(spelling) !==
          normalizeSupplierName(supplier.name),
      ),
    };
  });

  return {
    suppliers,
    missingEmail: suppliers.filter(lacksEmail).length,
    suggestions: unmatched.map((group) => ({
      name: group.name,
      otherSpellings: group.spellings.slice(1),
      sources: group.sources,
      similarTo: group.possibleSupplierIds.flatMap((id) => {
        const name = nameById.get(id);
        return name === undefined ? [] : [{ id, name }];
      }),
    })),
    shopifyProblem,
  };
}

/** The form's fields as the merchant typed them, so a rejected form can be shown again. */
export interface SupplierFormValues {
  name: string;
  email: string;
  leadTimeDays: string;
}

export type SupplierFormField = keyof SupplierFormValues;

export type SupplierFormErrors = Partial<
  Record<SupplierFormField | "form", string>
>;

export type SupplierFormResult =
  | { ok: true; supplierId: string }
  | { ok: false; values: SupplierFormValues; errors: SupplierFormErrors };

// The most spellings one "add" may carry. A suggestion groups a handful; this only stops a
// hand-made request from writing an unbounded number of rows.
const MAX_SPELLINGS = 50;

function text(form: FormData, field: string): string {
  const value = form.get(field);
  return typeof value === "string" ? value.trim() : "";
}

function readForm(form: FormData): {
  values: SupplierFormValues;
  leadTimeDays: number | null;
  errors: SupplierFormErrors;
} {
  const values = {
    name: text(form, "name"),
    email: text(form, "email"),
    leadTimeDays: text(form, "leadTimeDays"),
  };
  const errors: SupplierFormErrors = {};
  if (values.name.length === 0) errors.name = "Enter the supplier's name";

  let leadTimeDays: number | null = null;
  if (values.leadTimeDays.length > 0) {
    // Digits only: "1.5", "-3", "1e2" and "ten" are all rejected rather than rounded.
    if (/^\d{1,5}$/.test(values.leadTimeDays)) {
      leadTimeDays = Number(values.leadTimeDays);
    } else {
      errors.leadTimeDays = "Enter a whole number of days, or leave this empty";
    }
  }
  return { values, leadTimeDays, errors };
}

function readSpellings(form: FormData): string[] {
  return form
    .getAll("spelling")
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

function hasErrors(errors: SupplierFormErrors): boolean {
  return Object.keys(errors).length > 0;
}

/** Maps a rejected write onto the form. Anything unexpected is rethrown. */
function writeErrors(error: unknown): SupplierFormErrors {
  if (error instanceof ConflictError) return { name: error.message };
  if (error instanceof ValidationError) {
    const field = error.field;
    if (field === "name" || field === "email")
      return { [field]: error.message };
    if (field === "leadTimeDays") {
      return { leadTimeDays: "Enter a number of days from 0 to 3650" };
    }
    return { form: error.message };
  }
  throw error;
}

/**
 * Creates a supplier from a submitted form. Fields: `name`, `email`, `leadTimeDays`, and any
 * number of `spelling` values (other spellings of the name, saved as aliases).
 */
export async function createSupplierFromForm(
  data: ShopData,
  form: FormData,
): Promise<SupplierFormResult> {
  const { values, leadTimeDays, errors } = readForm(form);
  const spellings = readSpellings(form);
  if (spellings.length > MAX_SPELLINGS) {
    errors.form = "Too many spellings in one request";
  }
  if (hasErrors(errors)) return { ok: false, values, errors };

  try {
    const supplier = await data.suppliers.create({
      name: values.name,
      email: values.email,
      leadTimeDays,
      aliases: spellings,
    });
    return { ok: true, supplierId: supplier.id };
  } catch (error) {
    return { ok: false, values, errors: writeErrors(error) };
  }
}

/**
 * Updates a supplier from a submitted form (`name`, `email`, `leadTimeDays`). An empty email
 * or lead time clears the value. Throws NotFoundError when the supplier is not in this shop.
 */
export async function updateSupplierFromForm(
  data: ShopData,
  supplierId: string,
  form: FormData,
): Promise<SupplierFormResult> {
  const { values, leadTimeDays, errors } = readForm(form);
  if (hasErrors(errors)) return { ok: false, values, errors };

  try {
    await data.suppliers.update(supplierId, {
      name: values.name,
      email: values.email,
      leadTimeDays,
    });
    return { ok: true, supplierId };
  } catch (error) {
    return { ok: false, values, errors: writeErrors(error) };
  }
}

export type SpellingsResult = { ok: true } | { ok: false; error: string };

/**
 * Saves spellings found in Shopify as other names of an existing supplier: the answer to "this
 * is the same supplier as ...". Fields: `supplierId` and one or more `spelling` values.
 * Throws NotFoundError when the supplier is not in this shop.
 */
export async function addSpellingsFromForm(
  data: ShopData,
  form: FormData,
): Promise<SpellingsResult> {
  const supplierId = text(form, "supplierId");
  const spellings = readSpellings(form);
  if (supplierId.length === 0 || spellings.length === 0) {
    return { ok: false, error: "Choose a supplier and a spelling" };
  }
  if (spellings.length > MAX_SPELLINGS) {
    return { ok: false, error: "Too many spellings in one request" };
  }
  try {
    await data.suppliers.addAliases(supplierId, spellings);
    return { ok: true };
  } catch (error) {
    if (error instanceof ConflictError || error instanceof ValidationError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

/**
 * The suppliers page address after a successful submission. `added` is the supplier just
 * added, for the confirmation at the top. `formKey` keys the "Add a supplier" form: it changes
 * only when that form itself was saved, so its fields empty then and survive an add from a
 * suggestion row. A key that is not a plain ID is dropped.
 */
export function suppliersPageAfter(
  added: string | null,
  formKey: string,
): string {
  const params = new URLSearchParams();
  if (added) params.set("added", added);
  if (/^[A-Za-z0-9_-]{1,64}$/.test(formKey)) params.set("form", formKey);
  const query = params.toString();
  return query ? `/app/suppliers?${query}` : "/app/suppliers";
}

/** The name of the supplier the address says was just added, if it is still saved. */
export function addedSupplierName(
  suppliers: readonly { id: string; name: string }[],
  addedId: string | null,
): string | null {
  if (!addedId) return null;
  return suppliers.find((supplier) => supplier.id === addedId)?.name ?? null;
}
