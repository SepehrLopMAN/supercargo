import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { englishDataPath, tesseractOcr } from "./ocr.ts";

describe("englishDataPath", () => {
  test("points at the bundled language data", () => {
    assert.ok(existsSync(join(englishDataPath(), "eng.traineddata.gz")));
  });
});

describe("tesseractOcr", () => {
  test(
    "returns words with pixel boxes and confidence",
    { timeout: 60_000 },
    async () => {
      const { createCanvas } = await import("@napi-rs/canvas");
      const canvas = createCanvas(600, 120);
      const g = canvas.getContext("2d");
      g.fillStyle = "#ffffff";
      g.fillRect(0, 0, 600, 120);
      g.fillStyle = "#000000";
      g.font = "32px sans-serif";
      g.fillText("Quantity 12", 40, 70);
      const words = await tesseractOcr().recognize(
        canvas.toBuffer("image/png"),
      );
      assert.deepEqual(
        words.map((w) => w.text),
        ["Quantity", "12"],
      );
      const [first, second] = words;
      assert.ok(first.x >= 30 && first.x < 60, `x ${first.x}`);
      assert.ok(second.x > first.x + first.width);
      assert.ok(first.height > 10 && first.height < 60);
      assert.ok(first.confidence > 80 && first.confidence <= 100);
    },
  );
});
