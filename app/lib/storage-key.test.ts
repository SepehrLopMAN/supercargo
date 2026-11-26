import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  InvalidStorageKeyError,
  checkStorageShopId,
  newStorageKey,
  storageKeySegments,
} from "./storage-key.ts";

describe("storageKeySegments", () => {
  test("splits a key into shop id and file id", () => {
    assert.deepEqual(storageKeySegments("shop_1/abc-123"), [
      "shop_1",
      "abc-123",
    ]);
  });

  test("refuses keys that could name another path", () => {
    for (const key of [
      "",
      "shop",
      "shop/",
      "/id",
      "shop/../id",
      "../id",
      "shop/id/extra",
      "shop/i.d",
      "shop\\id",
      `shop/${"a".repeat(65)}`,
    ]) {
      assert.throws(() => storageKeySegments(key), InvalidStorageKeyError, key);
    }
  });
});

describe("checkStorageShopId", () => {
  test("accepts a plain segment and refuses anything else", () => {
    assert.equal(checkStorageShopId("shopA"), "shopA");
    for (const id of ["", "..", "a/b", "a b"]) {
      assert.throws(() => checkStorageShopId(id), InvalidStorageKeyError, id);
    }
  });
});

describe("newStorageKey", () => {
  test("makes a valid, unique key under the shop id", () => {
    const a = newStorageKey("shopE");
    const b = newStorageKey("shopE");
    assert.notEqual(a, b);
    assert.match(a, /^shopE\/[0-9a-f-]{36}$/);
    assert.deepEqual(storageKeySegments(a)[0], "shopE");
  });

  test("refuses a shop id that is not a plain segment", () => {
    assert.throws(() => newStorageKey("../x"), InvalidStorageKeyError);
  });
});
