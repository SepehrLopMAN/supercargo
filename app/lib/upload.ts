// Reads a multipart form without holding more than a set number of bytes in memory.
//
// `request.formData()` buffers the whole body, however large. The body is read here first, and
// reading stops as soon as it passes the limit, so an oversized upload costs at most `maxBytes`.

export class PayloadTooLargeError extends Error {
  constructor() {
    super("The request body is too large");
    this.name = "PayloadTooLargeError";
  }
}

export async function readFormDataWithLimit(
  request: Request,
  maxBytes: number,
): Promise<FormData> {
  const declared = request.headers.get("content-length");
  if (
    declared !== null &&
    /^\d+$/.test(declared) &&
    Number(declared) > maxBytes
  ) {
    throw new PayloadTooLargeError();
  }
  const contentType = request.headers.get("content-type") ?? "";
  if (!request.body) {
    return new Response(null, {
      headers: { "content-type": contentType },
    }).formData();
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new PayloadTooLargeError();
    }
    chunks.push(value);
  }
  return new Response(Buffer.concat(chunks), {
    headers: { "content-type": contentType },
  }).formData();
}
