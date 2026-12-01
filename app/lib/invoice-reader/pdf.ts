// PDFs, with pdf.js (pdfjs-dist, Apache-2.0): the text layer with positions, and for a scanned
// PDF without one, each page rendered to an image for OCR.
//
// pdf.js runs without loading fonts into the page and with its support files
// (character maps, standard fonts, decoders) read from node_modules, so it makes no network
// request.

import { createRequire } from "node:module";
import { dirname, join, sep } from "node:path";
import type { TextItem } from "./layout.ts";

/** Pages read from the text layer. */
export const MAX_TEXT_PAGES = 20;
/** Pages rendered for OCR: each takes a few seconds. */
export const MAX_OCR_PAGES = 5;
/** Fewer visible characters than this in the whole text layer means a scanned document. */
export const MIN_TEXT_CHARACTERS = 20;
/** Rendering scale for OCR: 3 × 72 = 216 dpi. */
const OCR_SCALE = 3;
/** Space left between pages when they are stacked into one layout. */
const PAGE_GAP = 50;

export class PdfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfError";
  }
}

const require = createRequire(import.meta.url);

/**
 * A pdf.js support folder in node_modules. pdf.js requires these paths to end in "/" and reads
 * them with fs, which accepts forward slashes on every platform, so Windows separators are
 * turned into "/" too.
 */
export function assetFolder(name: string): string {
  const folder = join(dirname(require.resolve("pdfjs-dist/package.json")), name);
  return folder.split(sep).join("/") + "/";
}

async function openPdf(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // pdf.js takes ownership of the buffer it is given, so it gets a copy.
  const task = pdfjs.getDocument({
    data: bytes.slice(),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    cMapUrl: assetFolder("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: assetFolder("standard_fonts"),
    wasmUrl: assetFolder("wasm"),
    iccUrl: assetFolder("iccs"),
  });
  try {
    return { task, doc: await task.promise };
  } catch {
    await task.destroy();
    throw new PdfError(
      "The file is not a readable PDF (damaged or password protected)",
    );
  }
}

export interface PdfText {
  items: TextItem[];
  pages: number;
  /** Visible characters in the text layer of the pages read. */
  characters: number;
  truncated: boolean;
}

/** The text layer of the first MAX_TEXT_PAGES pages, stacked top to bottom. */
export async function readPdfText(bytes: Uint8Array): Promise<PdfText> {
  const { task, doc } = await openPdf(bytes);
  try {
    const items: TextItem[] = [];
    let offset = 0;
    let characters = 0;
    const pages = Math.min(doc.numPages, MAX_TEXT_PAGES);
    for (let n = 1; n <= pages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [, , , d, x, baseline] = item.transform as number[];
        const height = item.height || Math.abs(d);
        characters += item.str.replace(/\s/g, "").length;
        items.push({
          text: item.str,
          x,
          y: offset + viewport.height - baseline - height,
          width: item.width,
          height,
          confidence: 95,
        });
      }
      offset += viewport.height + PAGE_GAP;
      page.cleanup();
    }
    return {
      items,
      pages: doc.numPages,
      characters,
      truncated: doc.numPages > pages,
    };
  } finally {
    await task.destroy();
  }
}

/** The first MAX_OCR_PAGES pages as PNG images. */
export async function renderPdfPages(
  bytes: Uint8Array,
): Promise<{ images: Uint8Array[]; pages: number }> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const { task, doc } = await openPdf(bytes);
  try {
    const images: Uint8Array[] = [];
    const pages = Math.min(doc.numPages, MAX_OCR_PAGES);
    for (let n = 1; n <= pages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: OCR_SCALE });
      const width = Math.ceil(viewport.width);
      const height = Math.ceil(viewport.height);
      if (width * height > 40_000_000)
        throw new PdfError("A page is too large to read");
      const canvas = createCanvas(width, height);
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: context as unknown as CanvasRenderingContext2D,
        viewport,
      }).promise;
      images.push(canvas.toBuffer("image/png"));
      page.cleanup();
    }
    return { images, pages: doc.numPages };
  } finally {
    await task.destroy();
  }
}
