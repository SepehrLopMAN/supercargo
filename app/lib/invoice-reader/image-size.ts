// Width and height of a PNG or JPEG from its header, without decoding it. Used to refuse
// images too large to run OCR on before any pixels are read.

export interface ImageSize {
  width: number;
  height: number;
}

/** Largest image OCR is run on: about a page scanned at 600 dpi. */
export const MAX_OCR_PIXELS = 40_000_000;

function u16(bytes: Uint8Array, at: number): number {
  return (bytes[at] << 8) | bytes[at + 1];
}

function u32(bytes: Uint8Array, at: number): number {
  return (
    ((bytes[at] << 24) >>> 0) +
    (bytes[at + 1] << 16) +
    (bytes[at + 2] << 8) +
    bytes[at + 3]
  );
}

export function pngSize(bytes: Uint8Array): ImageSize | null {
  // Signature (8 bytes), IHDR length (4), "IHDR" (4), width (4), height (4).
  if (bytes.length < 24) return null;
  const ihdr = String.fromCharCode(...bytes.subarray(12, 16));
  if (ihdr !== "IHDR") return null;
  return { width: u32(bytes, 16), height: u32(bytes, 20) };
}

export function jpegSize(bytes: Uint8Array): ImageSize | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    // Start-of-frame markers carry the size; C4 (Huffman), C8 and CC (arithmetic) do not.
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc
    ) {
      return { height: u16(bytes, at + 5), width: u16(bytes, at + 7) };
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    at += 2 + u16(bytes, at + 2);
  }
  return null;
}

export function imageSize(
  bytes: Uint8Array,
  kind: "png" | "jpeg",
): ImageSize | null {
  return kind === "png" ? pngSize(bytes) : jpegSize(bytes);
}
