import type { ActionFunctionArgs } from "react-router";
import { shopWebhookAction } from "../webhooks.server";

// Uninstall: deletes the store's sessions and everything the app stored for it.
export const action = ({ request }: ActionFunctionArgs) =>
  shopWebhookAction(request);
