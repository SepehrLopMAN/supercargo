// Run: node --test app/lib/shop-data.invoices.test.ts
// The invoice part of the data layer: upload checks, shop scoping, audit entries, retention.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { memoryStorage } from "./file-storage.ts";
import { FILE_ERRORS } from "./invoice-file.ts";
import {
  INVOICE_FILE_RETENTION_DAYS,
  NotFoundError,
  ValidationError,
  ensureShop,
  purgeExpiredInvoiceFiles,
  shopData,
} from "./shop-data.ts";
import type { ShopData } from "./shop-data.ts";
import { createTestDb } from "./test-db.ts";
import type { TestDb } from "./test-db.ts";

const PO_1 = "gid://shopify/InventoryPurchaseOrder/1";
const PDF = new TextEncoder().encode("%PDF-1.7\nsynthetic invoice\n%%EOF");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const DAY = 24 * 60 * 60 * 1000;

let testDb: TestDb;
let files: ReturnType<typeof memoryStorage>;
let counter = 0;

before(async () => {
  testDb = await createTestDb();
  files = memoryStorage();
});

after(async () => {
  await testDb.close();
});

async function newShop(): Promise<ShopData> {
  counter += 1;
  const shop = await ensureShop(
    testDb.db,
    `invoice-shop-${counter}.myshopify.com`,
  );
  return shopData(testDb.db, { shopId: shop.id, actor: "user:7" }, { files });
}

function upload(data: ShopData, fileName = "INV-001.pdf", bytes = PDF) {
  return data.invoices.upload({
    purchaseOrderId: PO_1,
    purchaseOrderName: "#PO1",
    fileName,
    bytes,
  });
}

const shopFiles = (data: ShopData) =>
  files.keys().filter((key) => key.startsWith(`${data.shopId}/`));

describe("invoices.upload", () => {
  test("stores the file and the row, with status uploaded and an audit entry", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    assert.equal(invoice.status, "uploaded");
    assert.equal(invoice.fileName, "INV-001.pdf");
    assert.equal(invoice.fileType, "pdf");
    assert.equal(invoice.fileSize, PDF.length);
    assert.equal(invoice.purchaseOrderId, PO_1);
    assert.equal(invoice.purchaseOrderName, "#PO1");
    assert.ok(invoice.storageKey?.startsWith(`${data.shopId}/`));
    assert.deepEqual(shopFiles(data), [invoice.storageKey]);

    const [entry] = await data.audit.list({ entityId: invoice.id });
    assert.equal(entry.action, "invoice.upload");
    assert.equal(entry.actor, "user:7");
    assert.deepEqual(entry.after, {
      purchaseOrderId: PO_1,
      purchaseOrderName: "#PO1",
      status: "uploaded",
      fileName: "INV-001.pdf",
      fileType: "pdf",
      fileSize: PDF.length,
    });
  });

  test("refuses a file whose bytes don't match its name, storing nothing", async () => {
    const data = await newShop();
    await assert.rejects(upload(data, "INV.pdf", PNG), (error) => {
      assert.ok(error instanceof ValidationError);
      assert.equal(error.field, "file");
      assert.equal(error.message, FILE_ERRORS.mismatch);
      return true;
    });
    assert.deepEqual(await data.invoices.list(), []);
    assert.deepEqual(shopFiles(data), []);
    assert.deepEqual(await data.audit.list(), []);
  });

  test("refuses a purchase order id that is not a Shopify purchase order", async () => {
    const data = await newShop();
    for (const purchaseOrderId of [
      "",
      "123",
      "gid://shopify/Order/1",
      "gid://shopify/InventoryPurchaseOrder/1 OR 1=1",
    ]) {
      await assert.rejects(
        data.invoices.upload({
          purchaseOrderId,
          purchaseOrderName: "#PO1",
          fileName: "a.pdf",
          bytes: PDF,
        }),
        (error) =>
          error instanceof ValidationError && error.field === "purchaseOrderId",
        purchaseOrderId,
      );
    }
    assert.deepEqual(shopFiles(data), []);
  });

  test("removes the stored file when the row can't be written", async () => {
    const data = await newShop();
    // A shop id that has no Shop row: the insert fails on its foreign key.
    const orphan = shopData(
      testDb.db,
      { shopId: "noSuchShop", actor: "user:7" },
      { files },
    );
    await assert.rejects(upload(orphan));
    assert.deepEqual(
      files.keys().filter((key) => key.startsWith("noSuchShop/")),
      [],
    );
    assert.deepEqual(shopFiles(data), []);
  });

  test("needs file storage", async () => {
    const shop = await ensureShop(testDb.db, "no-storage.myshopify.com");
    const data = shopData(testDb.db, { shopId: shop.id, actor: "user:7" });
    await assert.rejects(upload(data), /No file storage/);
  });
});

describe("invoices: shop scoping", () => {
  test("another shop can't list, get, read, change or delete an invoice", async () => {
    const owner = await newShop();
    const other = await newShop();
    const invoice = await upload(owner);

    assert.deepEqual(await other.invoices.list(), []);
    assert.equal(await other.invoices.get(invoice.id), null);
    await assert.rejects(other.invoices.readFile(invoice.id), NotFoundError);
    await assert.rejects(
      other.invoices.setStatus(invoice.id, "approved"),
      NotFoundError,
    );
    await assert.rejects(other.invoices.remove(invoice.id), NotFoundError);

    const still = await owner.invoices.get(invoice.id);
    assert.equal(still?.status, "uploaded");
    assert.deepEqual(shopFiles(owner), [invoice.storageKey]);
    assert.deepEqual(await other.audit.list(), []);
  });

  test("a line can't point at another shop's invoice", async () => {
    const owner = await newShop();
    const other = await newShop();
    const invoice = await upload(owner);
    await assert.rejects(
      testDb.db.invoiceLine.create({
        data: { shopId: other.shopId, invoiceId: invoice.id, position: 0 },
      }),
    );
    await testDb.db.invoiceLine.create({
      data: { shopId: owner.shopId, invoiceId: invoice.id, position: 0 },
    });
    const loaded = await owner.invoices.get(invoice.id);
    assert.equal(loaded?.lines.length, 1);
  });

  test("the expiry sweep of one shop leaves another shop's files alone", async () => {
    const a = await newShop();
    const b = await newShop();
    const now = new Date();
    const old = new Date(now.getTime() - 31 * DAY);
    const ia = await upload(a);
    const ib = await upload(b);
    await a.invoices.setStatus(ia.id, "approved", old);
    await b.invoices.setStatus(ib.id, "approved", old);

    assert.equal(await a.invoices.deleteExpiredFiles(now), 1);
    assert.deepEqual(shopFiles(a), []);
    assert.deepEqual(shopFiles(b), [ib.storageKey]);
  });
});

describe("invoices.readFile", () => {
  test("returns the bytes and audits the read", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    const file = await data.invoices.readFile(invoice.id);
    assert.deepEqual(file, {
      bytes: PDF,
      fileName: "INV-001.pdf",
      fileType: "pdf",
    });
    const [entry] = await data.audit.list({ entityId: invoice.id });
    assert.equal(entry.action, "invoice.file.read");
  });

  test("is NotFound once the file was deleted", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    await data.invoices.setStatus(
      invoice.id,
      "approved",
      new Date(Date.now() - 40 * DAY),
    );
    await data.invoices.deleteExpiredFiles();
    await assert.rejects(data.invoices.readFile(invoice.id), NotFoundError);
  });
});

describe("invoices.setStatus", () => {
  test("approval stamps approvedAt, leaving approval clears it, both audited", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    const at = new Date("2026-11-20T10:00:00Z");
    const approved = await data.invoices.setStatus(invoice.id, "approved", at);
    assert.equal(approved.status, "approved");
    assert.equal(approved.approvedAt?.toISOString(), at.toISOString());

    const back = await data.invoices.setStatus(invoice.id, "reviewed");
    assert.equal(back.approvedAt, null);

    const actions = (await data.audit.list({ entityId: invoice.id })).map(
      (entry) => [entry.action, entry.before, entry.after],
    );
    assert.deepEqual(actions.slice(0, 2), [
      ["invoice.status", { status: "approved" }, { status: "reviewed" }],
      ["invoice.status", { status: "uploaded" }, { status: "approved" }],
    ]);
  });

  test("the same status writes nothing; an unknown one is refused", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    await data.invoices.setStatus(invoice.id, "uploaded");
    assert.equal((await data.audit.list({ entityId: invoice.id })).length, 1);
    await assert.rejects(
      data.invoices.setStatus(invoice.id, "paid"),
      ValidationError,
    );
  });
});

describe("invoices.remove", () => {
  test("deletes the row, its lines and its file, and keeps a snapshot in the audit", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    await testDb.db.invoiceLine.create({
      data: { shopId: data.shopId, invoiceId: invoice.id, position: 0 },
    });
    await data.invoices.remove(invoice.id);
    assert.equal(await data.invoices.get(invoice.id), null);
    assert.equal(
      await testDb.db.invoiceLine.count({ where: { invoiceId: invoice.id } }),
      0,
    );
    assert.deepEqual(shopFiles(data), []);
    const [entry] = await data.audit.list({ entityId: invoice.id });
    assert.equal(entry.action, "invoice.delete");
    assert.equal(
      (entry.before as { fileName: string }).fileName,
      "INV-001.pdf",
    );
  });

  test("refuses to delete an approved invoice", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    await data.invoices.setStatus(invoice.id, "approved");
    await assert.rejects(data.invoices.remove(invoice.id), ValidationError);
    assert.ok(await data.invoices.get(invoice.id));
    assert.deepEqual(shopFiles(data), [invoice.storageKey]);
  });
});

describe("file retention", () => {
  test(`deletes the file ${INVOICE_FILE_RETENTION_DAYS} days after approval and keeps the row and lines`, async () => {
    const data = await newShop();
    const invoice = await upload(data);
    await testDb.db.invoiceLine.create({
      data: {
        shopId: data.shopId,
        invoiceId: invoice.id,
        position: 0,
        quantity: "12",
        unitPrice: "1.20",
      },
    });
    const approvedAt = new Date("2026-10-01T12:00:00Z");
    await data.invoices.setStatus(invoice.id, "approved", approvedAt);

    const justBefore = new Date(approvedAt.getTime() + 30 * DAY - 1);
    assert.equal(await data.invoices.deleteExpiredFiles(justBefore), 0);
    assert.deepEqual(shopFiles(data), [invoice.storageKey]);

    const due = new Date(approvedAt.getTime() + 30 * DAY);
    assert.equal(await data.invoices.deleteExpiredFiles(due), 1);
    assert.deepEqual(shopFiles(data), []);

    const kept = await data.invoices.get(invoice.id);
    assert.equal(kept?.storageKey, null);
    assert.equal(kept?.fileDeletedAt?.toISOString(), due.toISOString());
    assert.equal(kept?.lines.length, 1);
    assert.equal(kept?.lines[0].unitPrice, "1.20");

    const [entry] = await data.audit.list({ entityId: invoice.id });
    assert.equal(entry.action, "invoice.file.delete");
    assert.deepEqual(entry.after, { reason: "retention" });

    // A second run finds nothing more to do.
    assert.equal(await data.invoices.deleteExpiredFiles(due), 0);
  });

  test("never deletes the file of an invoice that is not approved", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    await data.invoices.setStatus(invoice.id, "reviewed");
    const muchLater = new Date(Date.now() + 365 * DAY);
    assert.equal(await data.invoices.deleteExpiredFiles(muchLater), 0);
    assert.deepEqual(shopFiles(data), [invoice.storageKey]);
  });

  test("purgeExpiredInvoiceFiles runs the rule for every shop as the system", async () => {
    // Its own database, so other tests' approved invoices don't count.
    const own = await createTestDb();
    const store = memoryStorage();
    const shop = async (domain: string) =>
      shopData(
        own.db,
        { shopId: (await ensureShop(own.db, domain)).id, actor: "user:7" },
        { files: store },
      );
    const a = await shop("purge-a.myshopify.com");
    const b = await shop("purge-b.myshopify.com");
    const filesOf = (data: ShopData) =>
      store.keys().filter((key) => key.startsWith(`${data.shopId}/`));
    const now = new Date("2027-06-01T00:00:00Z");
    const old = new Date(now.getTime() - 45 * DAY);
    const recent = new Date(now.getTime() - 5 * DAY);
    const ia = await upload(a);
    const ib = await upload(b);
    const ib2 = await upload(b, "INV-002.pdf");
    await a.invoices.setStatus(ia.id, "approved", old);
    await b.invoices.setStatus(ib.id, "approved", old);
    await b.invoices.setStatus(ib2.id, "approved", recent);

    try {
      assert.equal(await purgeExpiredInvoiceFiles(own.db, store, now), 2);
      assert.deepEqual(filesOf(a), []);
      assert.deepEqual(filesOf(b), [ib2.storageKey]);
      const [entry] = await b.audit.list({ entityId: ib.id });
      assert.equal(entry.actor, "system");
      assert.equal(entry.action, "invoice.file.delete");
    } finally {
      await own.close();
    }
  });
});

describe("file retention under concurrency", () => {
  test("two sweeps at once delete the file once and record it once", async () => {
    const data = await newShop();
    const invoice = await upload(data);
    const now = new Date();
    await data.invoices.setStatus(
      invoice.id,
      "approved",
      new Date(now.getTime() - 31 * DAY),
    );
    const counts = await Promise.all([
      data.invoices.deleteExpiredFiles(now),
      data.invoices.deleteExpiredFiles(now),
    ]);
    assert.equal(counts[0] + counts[1], 1);
    const deletions = (await data.audit.list({ entityId: invoice.id })).filter(
      (entry) => entry.action === "invoice.file.delete",
    );
    assert.equal(deletions.length, 1);
  });
});
