import type { LoaderFunctionArgs } from "react-router";
import { csvFileName, csvResponse } from "../lib/csv";
import { invoicesCsv } from "../lib/list-csv";
import { authenticateShop } from "../shop.server";

// Every invoice as CSV, with its status and the values read from it.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { data } = await authenticateShop(request);
  const invoices = await data.invoices.listForExport();
  return csvResponse(
    invoicesCsv(invoices),
    csvFileName("invoices", new Date()),
  );
};
