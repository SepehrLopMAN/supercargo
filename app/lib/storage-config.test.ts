// Run: node --test app/lib/storage-config.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { invoiceStorageDir } from "./storage-config.ts";

describe("invoiceStorageDir", () => {
  const cwd = resolve("/srv/app");

  test("defaults to uploads/invoices in the working directory", () => {
    assert.equal(invoiceStorageDir({}, cwd), resolve(cwd, "uploads/invoices"));
    assert.equal(
      invoiceStorageDir({ INVOICE_STORAGE_DIR: "  " }, cwd),
      resolve(cwd, "uploads/invoices"),
    );
  });

  test("takes INVOICE_STORAGE_DIR, relative to the working directory", () => {
    assert.equal(
      invoiceStorageDir({ INVOICE_STORAGE_DIR: "data/files" }, cwd),
      resolve(cwd, "data/files"),
    );
    const absolute = resolve("/var/lib/supercargo");
    assert.equal(
      invoiceStorageDir({ INVOICE_STORAGE_DIR: absolute }, cwd),
      absolute,
    );
  });
});
