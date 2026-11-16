// How a purchase order's receiving state is named and coloured, on every page that shows it.

import type { OrderReceivingStatus } from "./lib/receiving";

export type Tone = "neutral" | "info" | "success" | "warning" | "critical";

export const ORDER_STATUS: Record<
  OrderReceivingStatus,
  { label: string; tone: Tone }
> = {
  draft: { label: "Draft", tone: "neutral" },
  not_received: { label: "Not received", tone: "info" },
  partially_received: { label: "Partially received", tone: "warning" },
  received: { label: "Received", tone: "success" },
};
