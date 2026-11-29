import type { LoaderFunctionArgs } from "react-router";
import { csvFileName, csvResponse } from "../lib/csv";
import { suppliersCsv } from "../lib/list-csv";
import { authenticateShop } from "../shop.server";

// The saved suppliers as CSV, with their other spellings. Read from the app's own data only.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { data } = await authenticateShop(request);
  const suppliers = await data.suppliers.listWithAliases();
  return csvResponse(
    suppliersCsv(suppliers),
    csvFileName("suppliers", new Date()),
  );
};
