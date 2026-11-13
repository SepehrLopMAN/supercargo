// Shipments: where received quantities live.
//
// A purchase order is received through transfers, each transfer through shipments, and each
// shipment line records how many units were accepted, rejected or are still outstanding. The
// three levels are read with separate queries, because one nested query for all of them would
// exceed Shopify's single-query cost limit.

import type {
  PurchaseOrderTransfersQuery,
  ShipmentLinesQuery,
  TransferShipmentsQuery,
} from "../../types/admin.generated.d.ts";
import { fetchAll, nextCursor, runQuery } from "./client.ts";
import type { AdminGraphql, RunOptions } from "./client.ts";

const TRANSFERS_PER_PAGE = 10;
const SHIPMENTS_PER_TRANSFER = 20;
const SHIPMENTS_PER_PAGE = 50;
const LINES_PER_PAGE = 100;

const PURCHASE_ORDER_TRANSFERS = `#graphql
  query PurchaseOrderTransfers($id: ID!, $first: Int!, $after: String, $shipments: Int!) {
    inventoryPurchaseOrder(id: $id) {
      transfers(first: $first, after: $after) {
        nodes {
          id
          name
          status
          shipments(first: $shipments) {
            nodes {
              id
              name
              status
            }
            pageInfo {
              hasNextPage
              endCursor
            }
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

const TRANSFER_SHIPMENTS = `#graphql
  query TransferShipments($id: ID!, $first: Int!, $after: String) {
    inventoryTransfer(id: $id) {
      shipments(first: $first, after: $after) {
        nodes {
          id
          name
          status
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

const SHIPMENT_LINES = `#graphql
  query ShipmentLines($id: ID!, $first: Int!, $after: String) {
    inventoryShipment(id: $id) {
      lineItems(first: $first, after: $after) {
        nodes {
          id
          quantity
          acceptedQuantity
          rejectedQuantity
          unreceivedQuantity
          inventoryItem {
            id
          }
        }
        pageInfo {
          hasNextPage
          endCursor
        }
      }
    }
  }
`;

export type ShipmentStatus =
  "DRAFT" | "IN_TRANSIT" | "PARTIALLY_RECEIVED" | "RECEIVED" | "OTHER";

export interface ShipmentLine {
  id: string;
  inventoryItemId: string | null;
  /** Units on the shipment. */
  quantity: number;
  accepted: number;
  rejected: number;
  /** Units not yet accepted or rejected. */
  unreceived: number;
}

export interface Shipment {
  id: string;
  name: string;
  status: ShipmentStatus;
  transferId: string;
  lines: ShipmentLine[];
}

type TransferNode = NonNullable<
  PurchaseOrderTransfersQuery["inventoryPurchaseOrder"]
>["transfers"]["nodes"][number];
type ShipmentNode = TransferNode["shipments"]["nodes"][number];
type ShipmentLineNode = NonNullable<
  NonNullable<ShipmentLinesQuery["inventoryShipment"]>["lineItems"]
>["nodes"][number];

/** Every shipment made against a purchase order, with all of its lines. */
export async function listShipmentsForPurchaseOrder(
  graphql: AdminGraphql,
  purchaseOrderId: string,
  options: RunOptions = {},
): Promise<Shipment[]> {
  const transfers = await fetchAll<TransferNode>(
    `Transfers of ${purchaseOrderId}`,
    async (after) => {
      const data = await runQuery<PurchaseOrderTransfersQuery>(
        graphql,
        PURCHASE_ORDER_TRANSFERS,
        {
          id: purchaseOrderId,
          first: TRANSFERS_PER_PAGE,
          after,
          shipments: SHIPMENTS_PER_TRANSFER,
        },
        options,
      );
      return data.inventoryPurchaseOrder?.transfers;
    },
  );

  const shipments: Shipment[] = [];
  for (const transfer of transfers) {
    const shipmentNodes: ShipmentNode[] = [...transfer.shipments.nodes];
    if (transfer.shipments.pageInfo.hasNextPage) {
      const rest = await fetchAll<ShipmentNode>(
        `Shipments of transfer ${transfer.name}`,
        async (after) => {
          const data = await runQuery<TransferShipmentsQuery>(
            graphql,
            TRANSFER_SHIPMENTS,
            { id: transfer.id, first: SHIPMENTS_PER_PAGE, after },
            options,
          );
          return data.inventoryTransfer?.shipments;
        },
        {
          after: nextCursor(
            `Shipments of transfer ${transfer.name}`,
            transfer.shipments.pageInfo,
          ),
        },
      );
      shipmentNodes.push(...rest);
    }

    for (const shipment of shipmentNodes) {
      const lines = await fetchAll<ShipmentLineNode>(
        `Lines of shipment ${shipment.name}`,
        async (after) => {
          const data = await runQuery<ShipmentLinesQuery>(
            graphql,
            SHIPMENT_LINES,
            { id: shipment.id, first: LINES_PER_PAGE, after },
            options,
          );
          // A missing shipment is an error; a shipment whose (nullable) line connection is
          // null simply has no lines.
          if (!data.inventoryShipment) return null;
          return (
            data.inventoryShipment.lineItems ?? {
              nodes: [],
              pageInfo: { hasNextPage: false },
            }
          );
        },
      );
      shipments.push({
        id: shipment.id,
        name: shipment.name,
        status: shipment.status,
        transferId: transfer.id,
        lines: lines.map((line) => ({
          id: line.id,
          inventoryItemId: line.inventoryItem?.id ?? null,
          quantity: line.quantity,
          accepted: line.acceptedQuantity,
          rejected: line.rejectedQuantity,
          unreceived: line.unreceivedQuantity,
        })),
      });
    }
  }
  return shipments;
}

export interface ReceivedTotals {
  /** Units on shipments that have left the supplier (draft shipments don't count). */
  shipped: number;
  accepted: number;
  rejected: number;
  /** Shipped but not yet accepted or rejected. */
  unreceived: number;
}

/**
 * Totals per inventory item across a purchase order's shipments. Draft shipments are skipped:
 * nothing has moved yet. Lines whose product was deleted have no inventory item and are skipped.
 */
export function receivedByInventoryItem(
  shipments: readonly Shipment[],
): Map<string, ReceivedTotals> {
  const totals = new Map<string, ReceivedTotals>();
  for (const shipment of shipments) {
    if (shipment.status === "DRAFT") continue;
    for (const line of shipment.lines) {
      if (line.inventoryItemId === null) continue;
      const current = totals.get(line.inventoryItemId) ?? {
        shipped: 0,
        accepted: 0,
        rejected: 0,
        unreceived: 0,
      };
      current.shipped += line.quantity;
      current.accepted += line.accepted;
      current.rejected += line.rejected;
      current.unreceived += line.unreceived;
      totals.set(line.inventoryItemId, current);
    }
  }
  return totals;
}
