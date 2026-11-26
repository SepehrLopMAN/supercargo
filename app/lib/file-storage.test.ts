// Run: node --test app/lib/file-storage.test.ts
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  InvalidStorageKeyError,
  localDiskStorage,
  memoryStorage,
  newStorageKey,
} from "./file-storage.ts";
import type { FileStorage } from "./file-storage.ts";

let root: string;

before(() => {
  root = mkdtempSync(join(tmpdir(), "supercargo-files-"));
});

after(() => {
  rmSync(root, { recursive: true, force: true });
});

const data = (text: string) => new TextEncoder().encode(text);
const text = (bytes: Uint8Array | null) =>
  bytes === null ? null : new TextDecoder().decode(bytes);

function contract(name: string, make: () => FileStorage) {
  describe(name, () => {
    test("stores, reads and deletes a file", async () => {
      const files = make();
      const key = newStorageKey("shopA");
      await files.put(key, data("hello"));
      assert.equal(text(await files.get(key)), "hello");
      assert.equal(await files.delete(key), true);
      assert.equal(await files.get(key), null);
      assert.equal(await files.delete(key), false);
    });

    test("never replaces a file under a used key", async () => {
      const files = make();
      const key = newStorageKey("shopA");
      await files.put(key, data("first"));
      await assert.rejects(files.put(key, data("second")));
      assert.equal(text(await files.get(key)), "first");
    });

    test("deleteShop removes one shop's files and no other's", async () => {
      const files = make();
      const a1 = newStorageKey("shopB");
      const a2 = newStorageKey("shopB");
      const other = newStorageKey("shopC");
      await files.put(a1, data("1"));
      await files.put(a2, data("2"));
      await files.put(other, data("3"));
      await files.deleteShop("shopB");
      await files.deleteShop("shopB"); // safe to repeat
      assert.equal(await files.get(a1), null);
      assert.equal(await files.get(a2), null);
      assert.equal(text(await files.get(other)), "3");
    });

    test("refuses keys that could reach outside the folder", async () => {
      const files = make();
      for (const key of [
        "../x",
        "shopA/../../etc",
        "/etc/passwd",
        "shopA",
        "shopA/b/c",
        "shopA/",
        "shop A/x",
        "shopA/x.pdf",
      ]) {
        await assert.rejects(files.get(key), InvalidStorageKeyError, key);
        await assert.rejects(files.put(key, data("x")), InvalidStorageKeyError);
        await assert.rejects(files.delete(key), InvalidStorageKeyError);
      }
      await assert.rejects(files.deleteShop(".."), InvalidStorageKeyError);
      await assert.rejects(files.deleteShop(""), InvalidStorageKeyError);
    });
  });
}

contract("localDiskStorage", () => localDiskStorage(root));
contract("memoryStorage", () => memoryStorage());

describe("localDiskStorage on disk", () => {
  test("writes under <root>/<shopId>/, readable by the owner only, with no temporary file left", async () => {
    const files = localDiskStorage(root);
    const key = newStorageKey("shopD");
    await files.put(key, data("x"));
    const [, id] = key.split("/");
    assert.deepEqual(readdirSync(join(root, "shopD")), [id]);
    if (process.platform !== "win32") {
      assert.equal(statSync(join(root, "shopD", id)).mode & 0o777, 0o600);
    }
  });
});

describe("newStorageKey", () => {
  test("is unique and starts with the shop id", () => {
    const a = newStorageKey("shopE");
    const b = newStorageKey("shopE");
    assert.notEqual(a, b);
    assert.match(a, /^shopE\/[0-9a-f-]{36}$/);
  });

  test("refuses a shop id that is not a plain segment", () => {
    assert.throws(() => newStorageKey("../x"), InvalidStorageKeyError);
  });
});
