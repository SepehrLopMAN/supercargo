// Run: node --test app/lib/upload.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { PayloadTooLargeError, readFormDataWithLimit } from "./upload.ts";

function multipart(size: number): Request {
  const form = new FormData();
  form.set("intent", "upload");
  form.set("file", new File([new Uint8Array(size)], "inv.pdf"));
  return new Request("https://app.example/app/invoices", {
    method: "POST",
    body: form,
  });
}

/** A request that streams its body and does not say how long it is. */
function streamed(chunks: number, chunkSize: number): Request {
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === chunks) return controller.close();
      sent += 1;
      controller.enqueue(new Uint8Array(chunkSize));
    },
  });
  return new Request("https://app.example/app/invoices", {
    method: "POST",
    body,
    headers: { "content-type": "multipart/form-data; boundary=x" },
    duplex: "half",
  } as RequestInit);
}

describe("readFormDataWithLimit", () => {
  test("parses a form within the limit, file included", async () => {
    const form = await readFormDataWithLimit(multipart(1000), 10_000);
    assert.equal(form.get("intent"), "upload");
    const file = form.get("file");
    assert.ok(file instanceof File);
    assert.equal(file.name, "inv.pdf");
    assert.equal(file.size, 1000);
  });

  test("refuses a body over the limit", async () => {
    await assert.rejects(
      readFormDataWithLimit(multipart(20_000), 10_000),
      PayloadTooLargeError,
    );
  });

  test("refuses from the declared length without reading the body", async () => {
    const request = new Request("https://app.example/", {
      method: "POST",
      body: "x",
      headers: { "content-length": "999999", "content-type": "text/plain" },
    });
    await assert.rejects(
      readFormDataWithLimit(request, 10),
      PayloadTooLargeError,
    );
  });

  test("stops reading a streamed body once it passes the limit", async () => {
    await assert.rejects(
      readFormDataWithLimit(streamed(1000, 1024), 10 * 1024),
      PayloadTooLargeError,
    );
  });

  test("parses a urlencoded form too", async () => {
    const request = new Request("https://app.example/", {
      method: "POST",
      body: new URLSearchParams({ intent: "delete", invoiceId: "abc" }),
    });
    const form = await readFormDataWithLimit(request, 1000);
    assert.equal(form.get("invoiceId"), "abc");
  });
});
