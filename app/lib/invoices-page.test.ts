// Run: node --test app/lib/invoices-page.test.ts
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { Invoice } from "@prisma/client";
import { memoryStorage } from "./file-storage.ts";
import { FILE_ERRORS, MAX_INVOICE_FILE_BYTES } from "./invoice-file.ts";
import {
  deleteInvoiceFromForm,
  formatFileSize,
  loadInvoicesPage,
  orderChoices,
  toInvoiceRow,
  uploadInvoiceFromForm,
} from "./invoices-page.ts";
import { ensureShop, shopData } from "./shop-data.ts";
import type { ShopData } from "./shop-data.ts";
import { ShopifyAccessError, ShopifyThrottledError } from "./shopify/client.ts";
import type { PurchaseOrder } from "./shopify/purchase-orders.ts";
import { createTestDb } from "./test-db.ts";
import type { TestDb } from "./test-db.ts";

const PDF = new TextEncoder().encode("%PDF-1.7\nsynthetic invoice\n%%EOF");

function order(
  id: number,
  name: string,
  date: string,
  extra: Partial<PurchaseOrder> = {},
): PurchaseOrder {
  return {
    id: `gid://shopify/InventoryPurchaseOrder/${id}`,
    name,
    status: "ORDERED",
    currency: "EUR",
    supplierName: "Kestrel Supply",
    createdAt: `${date}T08:00:00Z`,
    orderedAt: `${date}T09:00:00Z`,
    lines: [],
    ...extra,
  };
}

const ORDERS = [
  order(1, "#PO1", "2026-11-01"),
  order(2, "#PO2", "2026-11-10", {
    status: "DRAFT",
    orderedAt: null,
    supplierName: null,
  }),
  order(3, "#PO3", "2026-11-05", { supplierName: "Harbor & Vine" }),
];

let testDb: TestDb;
let counter = 0;
const files = memoryStorage();

before(async () => {
  testDb = await createTestDb();
});

after(async () => {
  await testDb.close();
});

async function newShop(): Promise<ShopData> {
  counter += 1;
  const shop = await ensureShop(
    testDb.db,
    `page-shop-${counter}.myshopify.com`,
  );
  return shopData(testDb.db, { shopId: shop.id, actor: "user:1" }, { files });
}

function uploadForm(fields: {
  purchaseOrderId?: string;
  file?: File | string;
}) {
  const form = new FormData();
  form.set("intent", "upload");
  if (fields.purchaseOrderId !== undefined)
    form.set("purchaseOrderId", fields.purchaseOrderId);
  if (fields.file !== undefined) form.set("file", fields.file);
  return form;
}

const pdfFile = (name = "INV-7.pdf", bytes: Uint8Array<ArrayBuffer> = PDF) =>
  new File([bytes], name, { type: "application/pdf" });

describe("orderChoices", () => {
  test("newest first, labelled with supplier and date, drafts marked", () => {
    assert.deepEqual(orderChoices(ORDERS), [
      {
        id: "gid://shopify/InventoryPurchaseOrder/2",
        label: "#PO2 · 2026-11-10 (draft)",
      },
      {
        id: "gid://shopify/InventoryPurchaseOrder/3",
        label: "#PO3 · Harbor & Vine · 2026-11-05",
      },
      {
        id: "gid://shopify/InventoryPurchaseOrder/1",
        label: "#PO1 · Kestrel Supply · 2026-11-01",
      },
    ]);
  });
});

describe("formatFileSize", () => {
  test("bytes, KB and MB", () => {
    assert.equal(formatFileSize(820), "820 bytes");
    assert.equal(formatFileSize(14 * 1024 + 100), "14 KB");
    assert.equal(formatFileSize(Math.round(2.4 * 1024 * 1024)), "2.4 MB");
  });
});

describe("toInvoiceRow", () => {
  const base: Invoice = {
    id: "inv1",
    shopId: "s",
    purchaseOrderId: "gid://shopify/InventoryPurchaseOrder/1",
    purchaseOrderName: "#PO1",
    status: "uploaded",
    invoiceNo: null,
    invoiceDate: null,
    currency: null,
    subtotal: null,
    tax: null,
    shipping: null,
    total: null,
    fileName: "INV-7.pdf",
    fileType: "pdf",
    fileSize: 2048,
    storageKey: "s/x",
    fileDeletedAt: null,
    approvedAt: null,
    costsUpdatedAt: null,
    approvedBy: null,
    createdAt: new Date("2026-11-20T23:30:00Z"),
    updatedAt: new Date("2026-11-20T23:30:00Z"),
  };

  test("shows type, size, status and the day uploaded", () => {
    assert.deepEqual(toInvoiceRow(base), {
      id: "inv1",
      purchaseOrderName: "#PO1",
      fileName: "INV-7.pdf",
      fileType: "PDF",
      fileSize: "2 KB",
      status: "uploaded",
      uploadedOn: "2026-11-20",
      fileDeletedOn: null,
      canDelete: true,
    });
  });

  test("an approved invoice can't be deleted; a deleted file is shown as such", () => {
    const row = toInvoiceRow({
      ...base,
      status: "approved",
      storageKey: null,
      fileDeletedAt: new Date("2026-12-21T01:00:00Z"),
    });
    assert.equal(row.canDelete, false);
    assert.equal(row.fileDeletedOn, "2026-12-21");
  });

  test("a status the code doesn't know is shown as unknown", () => {
    assert.equal(toInvoiceRow({ ...base, status: "weird" }).status, "unknown");
  });
});

describe("loadInvoicesPage", () => {
  test("runs the retention rule first, then lists invoices and orders", async () => {
    const calls: string[] = [];
    const page = await loadInvoicesPage({
      deleteExpiredFiles: async () => {
        calls.push("expire");
        return 0;
      },
      listInvoices: async () => {
        calls.push("invoices");
        return [];
      },
      listOrders: async () => {
        calls.push("orders");
        return ORDERS;
      },
    });
    assert.equal(calls[0], "expire");
    assert.deepEqual(page.invoices, []);
    assert.equal(page.orders.ok && page.orders.value.length, 3);
  });

  test("still lists the invoices when Shopify can't be read", async () => {
    const reported: string[] = [];
    const data = await newShop();
    await data.invoices.upload({
      purchaseOrderId: ORDERS[0].id,
      purchaseOrderName: "#PO1",
      fileName: "a.pdf",
      bytes: PDF,
    });
    const page = await loadInvoicesPage({
      deleteExpiredFiles: () => data.invoices.deleteExpiredFiles(),
      listInvoices: () => data.invoices.list(),
      listOrders: async () => {
        throw new ShopifyAccessError("missing read_inventory_purchase_orders");
      },
      reportFailure: (what) => reported.push(what),
    });
    assert.equal(page.invoices.length, 1);
    assert.deepEqual(page.orders, { ok: false, problem: "access" });
    assert.deepEqual(reported, ["purchase orders"]);
  });
});

describe("uploadInvoiceFromForm", () => {
  test("stores the invoice against the chosen order, with the order's name", async () => {
    const data = await newShop();
    const result = await uploadInvoiceFromForm(
      data,
      uploadForm({ purchaseOrderId: ORDERS[2].id, file: pdfFile() }),
      async () => ORDERS,
    );
    assert.equal(result.ok, true);
    const [invoice] = await data.invoices.list();
    assert.equal(result.ok && result.invoiceId, invoice.id);
    assert.equal(invoice.purchaseOrderName, "#PO3");
    assert.equal(invoice.fileName, "INV-7.pdf");
  });

  test("asks for both fields when they are missing, without reading Shopify", async () => {
    const data = await newShop();
    let read = false;
    const result = await uploadInvoiceFromForm(
      data,
      uploadForm({}),
      async () => {
        read = true;
        return ORDERS;
      },
    );
    assert.deepEqual(result, {
      ok: false,
      values: { purchaseOrderId: "" },
      errors: {
        purchaseOrderId: "Choose a purchase order",
        file: "Choose a file to upload",
      },
    });
    assert.equal(read, false);
  });

  test("a text value in the file field is not a file", async () => {
    const data = await newShop();
    const result = await uploadInvoiceFromForm(
      data,
      uploadForm({ purchaseOrderId: ORDERS[0].id, file: "%PDF-1.7" }),
      async () => ORDERS,
    );
    assert.equal(!result.ok && result.errors.file, "Choose a file to upload");
  });

  test("an empty or oversized file is refused before anything is read", async () => {
    const data = await newShop();
    const empty = await uploadInvoiceFromForm(
      data,
      uploadForm({
        purchaseOrderId: ORDERS[0].id,
        file: pdfFile("a.pdf", new Uint8Array(0)),
      }),
      async () => ORDERS,
    );
    assert.equal(!empty.ok && empty.errors.file, FILE_ERRORS.empty);
    const big = new Uint8Array(MAX_INVOICE_FILE_BYTES + 1);
    big.set(PDF);
    const tooLarge = await uploadInvoiceFromForm(
      data,
      uploadForm({
        purchaseOrderId: ORDERS[0].id,
        file: pdfFile("a.pdf", big),
      }),
      async () => ORDERS,
    );
    assert.equal(!tooLarge.ok && tooLarge.errors.file, FILE_ERRORS.tooLarge);
    assert.deepEqual(await data.invoices.list(), []);
  });

  test("refuses an order that is not in the store", async () => {
    const data = await newShop();
    const result = await uploadInvoiceFromForm(
      data,
      uploadForm({
        purchaseOrderId: "gid://shopify/InventoryPurchaseOrder/999",
        file: pdfFile(),
      }),
      async () => ORDERS,
    );
    assert.equal(result.ok, false);
    assert.match(
      (!result.ok && result.errors.purchaseOrderId) || "",
      /not found in Shopify/,
    );
    assert.deepEqual(await data.invoices.list(), []);
  });

  test("saves nothing when the orders can't be read to check the choice", async () => {
    const data = await newShop();
    const result = await uploadInvoiceFromForm(
      data,
      uploadForm({ purchaseOrderId: ORDERS[0].id, file: pdfFile() }),
      async () => {
        throw new ShopifyThrottledError(4);
      },
    );
    assert.equal(result.ok, false);
    assert.equal(!result.ok && result.problem, "throttled");
    assert.ok(!result.ok && result.errors.form);
    assert.deepEqual(await data.invoices.list(), []);
  });

  test("returns the file check's message for a renamed file", async () => {
    const data = await newShop();
    const result = await uploadInvoiceFromForm(
      data,
      uploadForm({ purchaseOrderId: ORDERS[0].id, file: pdfFile("INV-7.png") }),
      async () => ORDERS,
    );
    assert.deepEqual(result, {
      ok: false,
      values: { purchaseOrderId: ORDERS[0].id },
      errors: { file: FILE_ERRORS.mismatch },
    });
  });
});

describe("deleteInvoiceFromForm", () => {
  function deleteForm(invoiceId: string) {
    const form = new FormData();
    form.set("intent", "delete");
    form.set("invoiceId", invoiceId);
    return form;
  }

  test("deletes the shop's own invoice", async () => {
    const data = await newShop();
    const invoice = await data.invoices.upload({
      purchaseOrderId: ORDERS[0].id,
      purchaseOrderName: "#PO1",
      fileName: "a.pdf",
      bytes: PDF,
    });
    assert.deepEqual(
      await deleteInvoiceFromForm(data, deleteForm(invoice.id)),
      {
        ok: true,
      },
    );
    assert.deepEqual(await data.invoices.list(), []);
  });

  test("another shop's invoice, or no id, is not found", async () => {
    const owner = await newShop();
    const other = await newShop();
    const invoice = await owner.invoices.upload({
      purchaseOrderId: ORDERS[0].id,
      purchaseOrderName: "#PO1",
      fileName: "a.pdf",
      bytes: PDF,
    });
    for (const id of [invoice.id, ""]) {
      const result = await deleteInvoiceFromForm(other, deleteForm(id));
      assert.equal(result.ok, false);
    }
    assert.equal((await owner.invoices.list()).length, 1);
  });

  test("an approved invoice is refused with a message", async () => {
    const data = await newShop();
    const invoice = await data.invoices.upload({
      purchaseOrderId: ORDERS[0].id,
      purchaseOrderName: "#PO1",
      fileName: "a.pdf",
      bytes: PDF,
    });
    await data.invoices.setStatus(invoice.id, "approved");
    assert.deepEqual(
      await deleteInvoiceFromForm(data, deleteForm(invoice.id)),
      {
        ok: false,
        error: "An approved invoice can't be deleted",
      },
    );
  });
});
