// Optical character recognition with Tesseract (tesseract.js, Apache-2.0), run inside the app.
//
// The engine (WebAssembly) and the English language data come from npm packages in
// node_modules; nothing is downloaded at run time and nothing is cached to disk.

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { TextItem } from "./layout.ts";

export interface OcrEngine {
  /** The words of a PNG or JPEG with their positions (pixels) and confidence. */
  recognize(image: Uint8Array): Promise<TextItem[]>;
}

const require = createRequire(import.meta.url);

/** Folder of the bundled English data (`eng.traineddata.gz`, LSTM integer model). */
export function englishDataPath(): string {
  return join(
    dirname(require.resolve("@tesseract.js-data/eng/package.json")),
    "4.0.0_best_int",
  );
}

/**
 * Tesseract with a new worker per document, ended when the document is read, so no memory is
 * held between uploads.
 */
export function tesseractOcr(): OcrEngine {
  return {
    async recognize(image) {
      const { createWorker, OEM } = await import("tesseract.js");
      const worker = await createWorker("eng", OEM.LSTM_ONLY, {
        langPath: englishDataPath(),
        cacheMethod: "none",
        gzip: true,
      });
      try {
        const result = await worker.recognize(
          Buffer.from(image),
          {},
          { blocks: true, text: false },
        );
        const items: TextItem[] = [];
        for (const block of result.data.blocks ?? []) {
          for (const paragraph of block.paragraphs) {
            for (const line of paragraph.lines) {
              for (const word of line.words) {
                const { x0, y0, x1, y1 } = word.bbox;
                items.push({
                  text: word.text,
                  x: x0,
                  y: y0,
                  width: x1 - x0,
                  height: y1 - y0,
                  confidence: Math.max(
                    0,
                    Math.min(100, Math.round(word.confidence)),
                  ),
                });
              }
            }
          }
        }
        return items;
      } finally {
        await worker.terminate();
      }
    },
  };
}
