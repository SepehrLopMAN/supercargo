import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { imageSize, jpegSize, pngSize } from "./image-size.ts";
import { sampleJpeg, samplePng } from "./test-fixtures.ts";

describe("imageSize", () => {
  test("reads PNG and JPEG dimensions from the header", async () => {
    assert.deepEqual(imageSize(await samplePng(), "png"), {
      width: 1190,
      height: 1684,
    });
    assert.deepEqual(imageSize(await sampleJpeg(), "jpeg"), {
      width: 1190,
      height: 1684,
    });
  });

  test("returns null for bytes that are not the format", () => {
    assert.equal(pngSize(new Uint8Array(30)), null);
    assert.equal(jpegSize(new Uint8Array([0xff, 0xd8, 0x00, 0x00])), null);
    assert.equal(jpegSize(new Uint8Array([1, 2, 3])), null);
  });
});
