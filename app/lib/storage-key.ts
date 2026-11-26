// Storage keys for uploaded files: "<shopId>/<random id>", made by the app, never from a file
// name. Kept apart from `file-storage.ts`, which uses Node's file system, so code that only
// needs a new key (shop-data, which route modules also import) stays free of Node modules.

const SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

export class InvalidStorageKeyError extends Error {
  constructor() {
    super("Invalid storage key");
    this.name = "InvalidStorageKeyError";
  }
}

/** Splits and checks a key, so no key can name a path outside the storage folder. */
export function storageKeySegments(key: string): [string, string] {
  const parts = key.split("/");
  if (parts.length !== 2 || !parts.every((part) => SEGMENT.test(part))) {
    throw new InvalidStorageKeyError();
  }
  return [parts[0], parts[1]];
}

/** The shop id, if it can be used as the first segment of a key. */
export function checkStorageShopId(shopId: string): string {
  if (!SEGMENT.test(shopId)) throw new InvalidStorageKeyError();
  return shopId;
}

/** A new key for a file of the shop. Uses Web Crypto, available in Node and the browser. */
export function newStorageKey(shopId: string): string {
  return `${checkStorageShopId(shopId)}/${globalThis.crypto.randomUUID()}`;
}
