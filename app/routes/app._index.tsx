import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  return { shop: session.shop };
};

// Placeholder home page. Replaced by the "needs attention" list (docs/roadmap.md, milestone 1).
export default function Index() {
  const { shop } = useLoaderData<typeof loader>();

  return (
    <s-page heading="Purchasing Assistant">
      <s-section heading="Installed">
        <s-paragraph>
          Connected to {shop}. Suppliers, purchase orders and invoice checks
          will appear here.
        </s-paragraph>
      </s-section>
    </s-page>
  );
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
