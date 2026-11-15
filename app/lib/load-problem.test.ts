// Run: node --test app/lib/load-problem.test.ts
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { loadFailureLine, problemOf } from "./load-problem.ts";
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
