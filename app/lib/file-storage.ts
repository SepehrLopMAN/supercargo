// Where uploaded files are kept. The app only talks to the `FileStorage` interface, so a hosted
// store can replace the local disk later without touching the callers.
//
// Keys are made by the app, never from a file name: "<shopId>/<random id>". Every file of a
// shop sits under its shop id, so `deleteShop` can remove all of them at once.

import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkStorageShopId, storageKeySegments } from "./storage-key.ts";

export { InvalidStorageKeyError, newStorageKey } from "./storage-key.ts";

export interface FileStorage {
  /** Stores the bytes under a key that must not be in use yet. */
  put(key: string, bytes: Uint8Array): Promise<void>;
  /** The stored bytes, or null when there is no file under the key. */
  get(key: string): Promise<Uint8Array | null>;
  /** Removes one file. False when there was none. */
  delete(key: string): Promise<boolean>;
  /** Removes every file of a shop. Safe to repeat. */
  deleteShop(shopId: string): Promise<void>;
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: unknown }).code === "ENOENT"
  );
}

/**
 * Files in a folder on the server's disk: `<root>/<shopId>/<id>`. A file is written under a
 * temporary name and renamed when complete, so a crash never leaves half a file under its key.
 * Files are readable by the server's user only.
 */
export function localDiskStorage(root: string): FileStorage {
  const base = resolve(root);
  const pathOf = (key: string) => join(base, ...storageKeySegments(key));

  return {
    async put(key, bytes) {
      const [shopId] = storageKeySegments(key);
      const path = pathOf(key);
      await mkdir(join(base, shopId), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${randomUUID()}.part`;
      let claimed = false;
      try {
        await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
        // Claim the key with an empty file first, so an existing file is never replaced:
        // keys are not reused. The rename then swaps the full file in at once.
        await writeFile(path, new Uint8Array(0), { flag: "wx", mode: 0o600 });
        claimed = true;
        await rename(temporary, path);
      } catch (error) {
        await rm(temporary, { force: true });
        if (claimed) await rm(path, { force: true });
        throw error;
      }
    },

    async get(key) {
      try {
        return new Uint8Array(await readFile(pathOf(key)));
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async delete(key) {
      try {
        await rm(pathOf(key));
        return true;
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    },

    async deleteShop(shopId) {
      await rm(join(base, checkStorageShopId(shopId)), {
        recursive: true,
        force: true,
      });
    },
  };
}

/** Keeps files in memory. For tests and for trying the app without a disk folder. */
export function memoryStorage(): FileStorage & { keys(): string[] } {
  const files = new Map<string, Uint8Array>();
  return {
    async put(key, bytes) {
      storageKeySegments(key);
      if (files.has(key)) throw new Error("A file with this key exists");
      files.set(key, new Uint8Array(bytes));
    },
    async get(key) {
      storageKeySegments(key);
      const bytes = files.get(key);
      return bytes ? new Uint8Array(bytes) : null;
    },
    async delete(key) {
      storageKeySegments(key);
      return files.delete(key);
    },
    async deleteShop(shopId) {
      const prefix = `${checkStorageShopId(shopId)}/`;
      for (const key of [...files.keys()]) {
        if (key.startsWith(prefix)) files.delete(key);
      }
    },
    keys() {
      return [...files.keys()].sort();
    },
  };
}
