import type { ActionFunctionArgs } from "react-router";
import { shopWebhookAction } from "../webhooks.server";

// Mandatory compliance webhooks: customers/data_request, customers/redact, shop/redact.
export const action = ({ request }: ActionFunctionArgs) =>
  shopWebhookAction(request);
