// Limits on what a merchant can save. One place, used by the data layer, the form parsers and
// the form fields, so the three cannot drift apart. No imports: safe to load in the browser.

export const MAX_SKU_LENGTH = 255;
/** Lead times, in days. */
export const MAX_DAYS = 3650;
export const MAX_PACK_SIZE = 1_000_000;
