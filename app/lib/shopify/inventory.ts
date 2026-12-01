// Inventory items: SKU, vendor, unit cost and stock per location.

import type {
  InventoryItemCostUpdateMutation,
  InventoryItemNamesQuery,
  InventoryItemsQuery,
} from "../../types/admin.generated.d.ts";
import {
  ShopifyLimitError,
  ShopifyResponseError,
  chunk,
  runQuery,
  toMoney,
  toVariantTitle,
} from "./client.ts";
import type { AdminGraphql, Money, RunOptions } from "./client.ts";

// Small batches keep the requested cost under the single-query limit:
// roughly ITEMS_PER_QUERY × (3 × LOCATIONS_PER_ITEM + 6).
const ITEMS_PER_QUERY = 10;
const LOCATIONS_PER_ITEM = 20;
const NAMES_PER_QUERY = 50;
const INVENTORY_ITEM_GID = /^gid:\/\/shopify\/InventoryItem\/\d+$/;

const INVENTORY_ITEMS = `#graphql
  query InventoryItems($ids: [ID!]!, $locations: Int!) {
    nodes(ids: $ids) {
      __typename
      ... on InventoryItem {
        id
        sku
        tracked
        unitCost {
          amount
          currencyCode
        }
        variant {
          id
          displayName
          product {
            id
            vendor
          }
        }
        inventoryLevels(first: $locations) {
          nodes {
            location {
              id
              name
            }
            quantities(names: ["available", "on_hand", "incoming"]) {
              name
              quantity
            }
          }
          pageInfo {
            hasNextPage
          }
        }
      }
    }
  }
`;

export interface StockLevel {
  locationId: string;
  locationName: string;
  available: number;
  onHand: number;
  /** Units on shipments in transit. Does not include ordered but unshipped purchase orders. */
  incoming: number;
}

export interface InventoryItem {
  id: string;
  sku: string | null;
  tracked: boolean;
  unitCost: Money | null;
  variantId: string;
  displayName: string;
  productId: string;
  vendor: string;
  levels: StockLevel[];
}

type ItemNode = Extract<
  NonNullable<InventoryItemsQuery["nodes"][number]>,
  { __typename: "InventoryItem" }
>;

function quantity(
  quantities: ItemNode["inventoryLevels"]["nodes"][number]["quantities"],
  name: string,
): number {
  return quantities.find((entry) => entry.name === name)?.quantity ?? 0;
}

function toItem(node: ItemNode): InventoryItem {
  if (node.inventoryLevels.pageInfo.hasNextPage) {
    throw new ShopifyLimitError(
      `Inventory item ${node.id} is stocked at more than ${LOCATIONS_PER_ITEM} locations`,
    );
  }
  return {
    id: node.id,
    sku: node.sku ?? null,
    tracked: node.tracked,
    unitCost: toMoney(node.unitCost, `Inventory item ${node.id}`),
    variantId: node.variant.id,
    displayName: node.variant.displayName,
    productId: node.variant.product.id,
    vendor: node.variant.product.vendor,
    levels: node.inventoryLevels.nodes.map((level) => ({
      locationId: level.location.id,
      locationName: level.location.name,
      available: quantity(level.quantities, "available"),
      onHand: quantity(level.quantities, "on_hand"),
      incoming: quantity(level.quantities, "incoming"),
    })),
  };
}

function uniqueItemIds(ids: readonly string[]): string[] {
  const unique = [...new Set(ids)];
  const invalid = unique.find((id) => !INVENTORY_ITEM_GID.test(id));
  if (invalid !== undefined) {
    throw new ShopifyResponseError(`Not an InventoryItem ID: ${invalid}`);
  }
  return unique;
}

/**
 * Loads inventory items by ID. Returns a map keyed by ID; an ID that no longer exists in the
 * store is simply absent. Duplicate IDs are fetched once.
 */
export async function getInventoryItems(
  graphql: AdminGraphql,
  ids: readonly string[],
  options: RunOptions = {},
): Promise<Map<string, InventoryItem>> {
  const unique = uniqueItemIds(ids);

  const items = new Map<string, InventoryItem>();
  for (const batch of chunk(unique, ITEMS_PER_QUERY)) {
    const data = await runQuery<InventoryItemsQuery>(
      graphql,
      INVENTORY_ITEMS,
      { ids: batch, locations: LOCATIONS_PER_ITEM },
      options,
    );
    for (const node of data.nodes) {
      if (node?.__typename === "InventoryItem") {
        items.set(node.id, toItem(node));
      }
    }
  }
  return items;
}

const INVENTORY_ITEM_NAMES = `#graphql
  query InventoryItemNames($ids: [ID!]!) {
    nodes(ids: $ids) {
      __typename
      ... on InventoryItem {
        id
        sku
        variant {
          title
          product {
            title
            vendor
          }
        }
      }
    }
  }
`;

/** A stock item as a merchant would recognise it: what it is called and who it comes from. */
export interface StockItem {
  inventoryItemId: string;
  productTitle: string;
  /** Null for a product without options. */
  variantTitle: string | null;
  sku: string | null;
  vendor: string;
}

/**
 * Names for inventory items, by ID: the light counterpart of `getInventoryItems`, without
 * costs or stock. An ID that no longer exists in the store is absent from the map.
 */
export async function getInventoryItemNames(
  graphql: AdminGraphql,
  ids: readonly string[],
  options: RunOptions = {},
): Promise<Map<string, StockItem>> {
  const items = new Map<string, StockItem>();
  for (const batch of chunk(uniqueItemIds(ids), NAMES_PER_QUERY)) {
    const data = await runQuery<InventoryItemNamesQuery>(
      graphql,
      INVENTORY_ITEM_NAMES,
      { ids: batch },
      options,
    );
    for (const node of data.nodes) {
      if (node?.__typename !== "InventoryItem") continue;
      items.set(node.id, {
        inventoryItemId: node.id,
        productTitle: node.variant.product.title,
        variantTitle: toVariantTitle(node.variant.title),
        sku: node.sku?.trim() || null,
        vendor: node.variant.product.vendor,
      });
    }
  }
  return items;
}

const INVENTORY_ITEM_COST_UPDATE = `#graphql
  mutation InventoryItemCostUpdate($id: ID!, $input: InventoryItemInput!) {
    inventoryItemUpdate(id: $id, input: $input) {
      inventoryItem {
        id
        unitCost {
          amount
          currencyCode
        }
      }
      userErrors {
        field
        message
      }
    }
  }
`;

/**
 * Sets an inventory item's unit cost, in the store's currency. Needs the `write_inventory`
 * scope. Returns Shopify's message when it refuses the change (for example a deleted item),
 * or null when the cost was saved.
 */
export async function updateUnitCost(
  graphql: AdminGraphql,
  inventoryItemId: string,
  cost: string,
  options: RunOptions = {},
): Promise<string | null> {
  uniqueItemIds([inventoryItemId]);
  const data = await runQuery<InventoryItemCostUpdateMutation>(
    graphql,
    INVENTORY_ITEM_COST_UPDATE,
    { id: inventoryItemId, input: { cost } },
    options,
  );
  const result = data.inventoryItemUpdate;
  if (!result) return "Shopify did not update the item";
  if (result.userErrors.length > 0) {
    return result.userErrors.map((e) => e.message).join("; ");
  }
  return result.inventoryItem ? null : "Shopify did not update the item";
}
