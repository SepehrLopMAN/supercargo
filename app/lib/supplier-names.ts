// Groups the supplier names found in Shopify (product vendors, purchase order suppliers) so
// that spelling variants of one supplier appear once, and ties each group to a saved supplier
// when there is one. Pure functions: no database, no API.

import { normalizeSupplierName } from "./shop-data.ts";

/** Where a name was seen in Shopify. */
export type NameSource = "vendor" | "purchase_order";

export interface NameSighting {
  name: string;
  source: NameSource;
}

export interface KnownSupplier {
  id: string;
  name: string;
  /** Other spellings already saved for this supplier. Any form; they are normalised here. */
  aliases: string[];
}

/** What Shopify calls a saved supplier. */
export interface MatchedNames {
  /** Distinct spellings seen in Shopify: product vendors first, then the most frequent. */
  spellings: string[];
  sources: NameSource[];
}

/** A name seen in Shopify that is not a saved supplier yet. */
export interface NameGroup {
  /** The spelling to show and to save: a product vendor's if there is one, else the most frequent. */
  name: string;
  /** Every distinct spelling in the group, `name` first. */
  spellings: string[];
  sources: NameSource[];
  /**
   * Saved suppliers this group might belong to. Filled only when the loose comparison points
   * at more than one of them, so the group could not be assigned automatically.
   */
  possibleSupplierIds: string[];
}

export interface NameMatches {
  /** Keyed by supplier id. Suppliers that were not seen in Shopify have no entry. */
  matched: Map<string, MatchedNames>;
  /** Sorted by name. */
  unmatched: NameGroup[];
}

// Legal forms that say nothing about which supplier is meant. Short words that are also
// ordinary words in some language ("as", "ag", "sa", "ab") are deliberately left out.
const LEGAL_FORMS = new Set([
  "ltd",
  "limited",
  "inc",
  "incorporated",
  "llc",
  "llp",
  "plc",
  "corp",
  "corporation",
  "co",
  "company",
  "gmbh",
  "pty",
  "bv",
  "srl",
  "sarl",
]);

const SOURCE_ORDER: NameSource[] = ["vendor", "purchase_order"];

/** A spelling as it is shown: Unicode-normalised and single-spaced, case kept. */
function tidy(name: string): string {
  return name.normalize("NFKC").trim().replace(/\s+/g, " ");
}

/**
 * The loose form in which two spellings count as the same supplier: case, punctuation,
 * "&" versus "and", a leading "the" and trailing legal forms are ignored.
 * "ACME Trading Co., Ltd." and "Acme Trading" share a key; "Acme Trading" and "Acme Tools"
 * do not.
 */
export function matchKey(name: string): string {
  const exact = normalizeSupplierName(name);
  const words = exact
    .replace(/[&+]/g, " and ")
    .replace(/['’`]/g, "")
    // Marks (\p{M}) stay: in many scripts they are the vowels, not decoration.
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length > 1 && words[0] === "the") words.shift();
  while (words.length > 1 && LEGAL_FORMS.has(words[words.length - 1])) {
    words.pop();
  }
  // A name made only of punctuation has no words; fall back to the exact form.
  return words.length > 0 ? words.join(" ") : exact;
}

interface Spelling {
  /** The casing to show: see `shownText`. */
  text: string;
  /** How often each casing of this spelling was seen, per source. */
  casings: Map<string, Record<NameSource, number>>;
  count: number;
  sources: Set<NameSource>;
}

/**
 * Picks the casing to show for one spelling. A vendor's casing wins, because the merchant
 * typed it on their own products; among purchase orders the most frequent casing wins.
 */
function shownText(casings: Spelling["casings"]): string {
  const ranked = [...casings.entries()].sort(
    ([textA, a], [textB, b]) =>
      Math.sign(b.vendor) - Math.sign(a.vendor) ||
      b.purchase_order - a.purchase_order ||
      textA.localeCompare(textB),
  );
  return ranked[0][0];
}

function bySpellingRank(a: Spelling, b: Spelling): number {
  // The vendor list holds each name once and purchase orders repeat a name per order, so
  // their counts can't be compared: a spelling used as a product vendor ranks first. After
  // that the most frequent, then the longer one, which is usually the more complete name.
  return (
    Number(b.sources.has("vendor")) - Number(a.sources.has("vendor")) ||
    b.count - a.count ||
    b.text.length - a.text.length ||
    a.text.localeCompare(b.text)
  );
}

function sourcesOf(spellings: Spelling[]): NameSource[] {
  return SOURCE_ORDER.filter((source) =>
    spellings.some((spelling) => spelling.sources.has(source)),
  );
}

/**
 * Matches the names seen in Shopify against the saved suppliers.
 *
 * A spelling belongs to a saved supplier when it equals one of that supplier's saved
 * spellings, or when the loose comparison (`matchKey`) points at exactly one supplier. The
 * remaining spellings are grouped by `matchKey` into suggestions.
 */
export function matchNames(
  sightings: readonly NameSighting[],
  known: readonly KnownSupplier[],
): NameMatches {
  // 1. Distinct spellings, compared the way the database compares names.
  const spellings = new Map<string, Spelling>();
  for (const sighting of sightings) {
    const text = tidy(sighting.name);
    if (text.length === 0) continue;
    const exact = normalizeSupplierName(text);
    const entry = spellings.get(exact) ?? {
      text,
      casings: new Map<string, Record<NameSource, number>>(),
      count: 0,
      sources: new Set<NameSource>(),
    };
    const casing = entry.casings.get(text) ?? { vendor: 0, purchase_order: 0 };
    casing[sighting.source] += 1;
    entry.casings.set(text, casing);
    entry.count += 1;
    entry.sources.add(sighting.source);
    spellings.set(exact, entry);
  }
  for (const entry of spellings.values()) entry.text = shownText(entry.casings);

  // 2. Index the saved suppliers by exact spelling and by loose key.
  const supplierByExact = new Map<string, string>();
  const suppliersByKey = new Map<string, Set<string>>();
  for (const supplier of known) {
    for (const spelling of [supplier.name, ...supplier.aliases]) {
      const exact = normalizeSupplierName(spelling);
      if (exact.length === 0) continue;
      if (!supplierByExact.has(exact)) supplierByExact.set(exact, supplier.id);
      const key = matchKey(spelling);
      const ids = suppliersByKey.get(key) ?? new Set<string>();
      ids.add(supplier.id);
      suppliersByKey.set(key, ids);
    }
  }

  // 3. Assign each spelling to a supplier, or collect it into a group by loose key.
  const matchedSpellings = new Map<string, Spelling[]>();
  const groups = new Map<string, Spelling[]>();
  for (const [exact, spelling] of spellings) {
    const key = matchKey(spelling.text);
    const candidates = suppliersByKey.get(key);
    const supplierId =
      supplierByExact.get(exact) ??
      (candidates?.size === 1 ? [...candidates][0] : undefined);
    const bucket = supplierId === undefined ? groups : matchedSpellings;
    const bucketKey = supplierId ?? key;
    bucket.set(bucketKey, [...(bucket.get(bucketKey) ?? []), spelling]);
  }

  const matched = new Map<string, MatchedNames>();
  for (const [supplierId, list] of matchedSpellings) {
    matched.set(supplierId, {
      spellings: [...list].sort(bySpellingRank).map((entry) => entry.text),
      sources: sourcesOf(list),
    });
  }

  const unmatched: NameGroup[] = [];
  for (const [key, list] of groups) {
    const ranked = [...list].sort(bySpellingRank);
    unmatched.push({
      name: ranked[0].text,
      spellings: ranked.map((entry) => entry.text),
      sources: sourcesOf(list),
      possibleSupplierIds: [...(suppliersByKey.get(key) ?? [])].sort(),
    });
  }
  unmatched.sort((a, b) => a.name.localeCompare(b.name));

  return { matched, unmatched };
}
