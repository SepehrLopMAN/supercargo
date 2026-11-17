// What an item is called on a page: its product, then its variant when it has one.

/** "Mug · Blue", "Mug", or "Untitled item" when Shopify gave neither part. */
export function itemTitle(
  productTitle: string | null | undefined,
  variantTitle: string | null | undefined,
): string {
  const parts = [productTitle, variantTitle]
    .map((part) => part?.trim() ?? "")
    .filter((part) => part !== "");
  return parts.length > 0 ? parts.join(" · ") : "Untitled item";
}
