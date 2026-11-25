// Recognises the header row of a line-item table and which column holds which field, from the
// header texts in their common spellings (English first, a few German, French, Spanish,
// Italian, Dutch and Turkish ones).

import type { ColumnMapping, HeaderField, LineField } from "./types.ts";

/** "Unit Price (EUR)" → "unit price eur": lower case, no accents, punctuation as spaces. */
export function normaliseLabel(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/ı/g, "i")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// For each field: labels that name it on their own. A header cell matches when it equals one
// of them, or starts with one followed by more words ("qty shipped", "amount eur").
const LINE_LABELS: Record<LineField, string[]> = {
  description: [
    "description",
    "item description",
    "product description",
    "product",
    "product name",
    "item name",
    "item",
    "items",
    "article",
    "goods",
    "details",
    "name",
    "particulars",
    "beschreibung",
    "bezeichnung",
    "artikelbezeichnung",
    "designation",
    "descripcion",
    "descrizione",
    "omschrijving",
    "aciklama",
    "urun",
    "urun adi",
  ],
  supplierSku: [
    "sku",
    "item code",
    "item no",
    "item number",
    "item ref",
    "product code",
    "product no",
    "part no",
    "part number",
    "part",
    "code",
    "article no",
    "article number",
    "art no",
    "ref",
    "reference",
    "catalog no",
    "catalogue no",
    "style",
    "style no",
    "model",
    "artikelnummer",
    "artikel nr",
    "art nr",
    "reference produit",
    "codigo",
    "codice",
    "artikelnr",
    "stok kodu",
    "urun kodu",
  ],
  quantity: [
    "qty",
    "quantity",
    "qty shipped",
    "qty invoiced",
    "qty delivered",
    "quantity shipped",
    "quantity invoiced",
    "units",
    "pcs",
    "pieces",
    "count",
    "menge",
    "anzahl",
    "quantite",
    "qte",
    "cantidad",
    "quantita",
    "aantal",
    "miktar",
    "adet",
  ],
  unitPrice: [
    "unit price",
    "price",
    "unit cost",
    "cost",
    "rate",
    "price each",
    "each",
    "net price",
    "unit net price",
    "price per unit",
    "preis",
    "einzelpreis",
    "stuckpreis",
    "prix unitaire",
    "prix",
    "precio unitario",
    "precio",
    "prezzo unitario",
    "prezzo",
    "prijs",
    "stukprijs",
    "birim fiyat",
    "fiyat",
  ],
  lineTotal: [
    "total",
    "amount",
    "line total",
    "ext price",
    "extended price",
    "extension",
    "ext",
    "net amount",
    "line amount",
    "value",
    "net total",
    "total price",
    "gesamt",
    "gesamtpreis",
    "betrag",
    "montant",
    "total ht",
    "importe",
    "importo",
    "bedrag",
    "totaal",
    "tutar",
    "toplam",
  ],
};

// Words after a quantity label that mean it is not the billed quantity.
const NOT_BILLED = /\b(ordered|backorder|back order|bo|remaining|open)\b/;

/** Which field a header text names, and how well: 2 for an exact label, 1 for a prefix. */
export function labelField(
  text: string,
): { field: LineField; score: number } | null {
  const label = normaliseLabel(text);
  if (!label) return null;
  let best: { field: LineField; score: number } | null = null;
  for (const field of Object.keys(LINE_LABELS) as LineField[]) {
    for (const candidate of LINE_LABELS[field]) {
      let score = 0;
      if (label === candidate) score = 2;
      else if (label.startsWith(`${candidate} `)) score = 1;
      if (score === 0) continue;
      if (field === "quantity" && NOT_BILLED.test(label)) score = 0.5;
      // The longest matching label wins: "unit price" over "price", "item code" over "item".
      const weighted = score + candidate.length / 100;
      if (!best || weighted > best.score) best = { field, score: weighted };
    }
  }
  return best;
}

/**
 * The mapping a row would give as a table header, or null when it does not look like one.
 * A header names at least one amount column (quantity, unit price or total) and what the
 * line is (description or SKU). Each field takes the best-matching column, each column one
 * field.
 */
export function headerMapping(cells: string[]): ColumnMapping | null {
  const candidates: { field: LineField; column: number; score: number }[] = [];
  cells.forEach((text, column) => {
    const match = labelField(text);
    if (match) candidates.push({ ...match, column });
  });
  candidates.sort((a, b) => b.score - a.score || a.column - b.column);
  const mapping: ColumnMapping = {};
  const used = new Set<number>();
  for (const { field, column } of candidates) {
    if (mapping[field] !== undefined || used.has(column)) continue;
    mapping[field] = column;
    used.add(column);
  }
  const hasAmount =
    mapping.quantity !== undefined ||
    mapping.unitPrice !== undefined ||
    mapping.lineTotal !== undefined;
  const hasWhat =
    mapping.description !== undefined || mapping.supplierSku !== undefined;
  return hasAmount && hasWhat && used.size >= 2 ? mapping : null;
}

/** The first row, among the first `limit`, that reads as a table header. */
export function findHeaderRow(
  rows: string[][],
  limit = 60,
): { row: number; mapping: ColumnMapping } | null {
  for (let row = 0; row < Math.min(rows.length, limit); row++) {
    const mapping = headerMapping(rows[row]);
    if (mapping) return { row, mapping };
  }
  return null;
}

// Labels of the invoice's own fields: its number and date, and the totals under the table.
const HEADER_LABELS: [HeaderField, RegExp][] = [
  [
    "subtotal",
    /^(sub ?total|net total|total net|nett total|goods total|zwischensumme|nettobetrag|sous total|total ht|subtotal neto|imponibile|ara toplam|subtotaal)\b/,
  ],
  ["tax", /^(tax|vat|gst|hst|pst|sales tax|mwst|ust|tva|iva|kdv|btw)\b/],
  [
    "shipping",
    /^(shipping|freight|delivery|carriage|postage|shipping handling|versand|versandkosten|fracht|frais de port|livraison|envio|spedizione|verzendkosten|kargo|nakliye)\b/,
  ],
  [
    "total",
    /^(total|grand total|invoice total|total due|amount due|balance due|total amount|total payable|amount payable|gesamtbetrag|rechnungsbetrag|endbetrag|total ttc|total a pagar|totale|totaal|genel toplam|toplam)\b/,
  ],
  [
    "invoiceDate",
    /^(invoice date|date of invoice|date|dated|rechnungsdatum|datum|date de facture|fecha|tarih|fatura tarihi)\b/,
  ],
  [
    "invoiceNumber",
    /^((invoice|inv|bill|rechnung|facture|factura|fattura|factuur|fatura)\s*(no|nr|number|num|n o|n|id|ref)|invoice|rechnung|facture|factura|fattura|factuur|fatura)$/,
  ],
];

/** Which of the invoice's own fields a label names, if any. */
export function headerLabelField(text: string): HeaderField | null {
  const label = normaliseLabel(text.replace(/#/g, " no "));
  if (!label) return null;
  for (const [field, pattern] of HEADER_LABELS) {
    if (!pattern.test(label)) continue;
    if (field !== "total") return field;
    // "Total excl. VAT" is the subtotal, "Total VAT" the tax, "Total incl. VAT" the total.
    if (/\b(excl|excluding|ex|before|net|nett|without)\b/.test(label))
      return "subtotal";
    if (/\b(incl|including|inc|with)\b/.test(label)) return "total";
    if (/\b(tax|vat|gst|hst|mwst|ust|tva|iva|kdv|btw)\b/.test(label))
      return "tax";
    if (/\b(shipping|freight|delivery)\b/.test(label)) return "shipping";
    return "total";
  }
  return null;
}
