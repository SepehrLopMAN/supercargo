// Run: node --test app/lib/load-problem.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadFailureLine, problemOf, readFromShopify } from "./load-problem.ts";
import {
  ShopifyAccessError,
  ShopifyGraphqlError,
  ShopifyLimitError,
  ShopifyResponseError,
  ShopifyThrottledError,
} from "./shopify/client.ts";

describe("problemOf", () => {
  test("maps each error type to the reason a page explains", () => {
    assert.equal(problemOf(new ShopifyAccessError("denied")), "access");
    assert.equal(problemOf(new ShopifyThrottledError(4)), "throttled");
    assert.equal(problemOf(new ShopifyLimitError("too many")), "limit");
    assert.equal(problemOf(new ShopifyGraphqlError(["boom"], [])), "shopify");
    assert.equal(problemOf(new ShopifyResponseError("no data")), "shopify");
  });
});

describe("loadFailureLine", () => {
  test("names what was read, the error type and its message", () => {
    assert.equal(
      loadFailureLine(
        "product vendors",
        new ShopifyAccessError("Access denied for productVendors field."),
      ),
      "[shopify] could not read product vendors: ShopifyAccessError: Access denied for productVendors field.",
    );
  });

  test("adds GraphQL error codes when there are any", () => {
    assert.equal(
      loadFailureLine(
        "purchase orders",
        new ShopifyGraphqlError(
          ["Field 'origin' doesn't exist", "Variable $first is invalid"],
          ["undefinedField", "INVALID_VARIABLE"],
        ),
      ),
      "[shopify] could not read purchase orders: ShopifyGraphqlError: Field 'origin' doesn't exist; Variable $first is invalid (codes: undefinedField, INVALID_VARIABLE)",
    );
    assert.equal(
      loadFailureLine("purchase orders", new ShopifyGraphqlError(["boom"], [])),
      "[shopify] could not read purchase orders: ShopifyGraphqlError: boom",
    );
  });

  test("stays on one line and has a bounded length", () => {
    const line = loadFailureLine(
      "purchase orders",
      new ShopifyResponseError(`first\n  second\t${"x".repeat(2000)}`),
    );
    assert.equal(line.includes("\n"), false);
    assert.match(line, /ShopifyResponseError: first second x+\.\.\.$/);
    assert.ok(line.length < 600);
  });
});

describe("readFromShopify", () => {
  test("a read that works gives its value and reports nothing", async () => {
    const reports: string[] = [];
    const read = await readFromShopify(
      "product vendors",
      async () => ["Acme Trading"],
      (what) => {
        reports.push(what);
      },
    );
    assert.deepEqual(read, { ok: true, value: ["Acme Trading"] });
    assert.deepEqual(reports, []);
  });

  test("a Shopify failure becomes a problem and is reported once", async () => {
    const reports: [string, Error][] = [];
    const denied = new ShopifyAccessError("denied");
    const read = await readFromShopify(
      "product vendors",
      async () => {
        throw denied;
      },
      (what, error) => {
        reports.push([what, error]);
      },
    );
    assert.deepEqual(read, { ok: false, problem: "access" });
    assert.deepEqual(reports, [["product vendors", denied]]);

    // Reporting is optional.
    assert.deepEqual(
      await readFromShopify("purchase orders", async () => {
        throw new ShopifyThrottledError(4);
      }),
      { ok: false, problem: "throttled" },
    );
  });

  test("anything that is not a Shopify failure is rethrown, unreported", async () => {
    const reports: string[] = [];
    const report = (what: string) => {
      reports.push(what);
    };
    await assert.rejects(
      readFromShopify(
        "product vendors",
        async () => {
          throw new TypeError("bug");
        },
        report,
      ),
      TypeError,
    );
    // An auth restart is a thrown Response; it must reach the route untouched.
    const restart = new Response(null, { status: 302 });
    await assert.rejects(
      readFromShopify(
        "product vendors",
        async () => {
          throw restart;
        },
        report,
      ),
      (error) => error === restart,
    );
    assert.deepEqual(reports, []);
  });
});
