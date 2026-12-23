import { taskSummaryCardSchema } from "@clarkcant/contracts";

export const websitePreviewSchema = taskSummaryCardSchema.shape.websitePreview.unwrap();
export type WebsitePreviewBinding = ReturnType<typeof websitePreviewSchema.parse>;

const MAX_BYTES = 8 * 1024 * 1024;

/** Bound the decoded response stream too. Content-Length may be missing or describe a compressed response. */
export async function verifiedPreviewPng(
  response: Response, binding: WebsitePreviewBinding | { sizeBytes: number; digest: string },
): Promise<Blob> {
  const limit = "sizeBytes" in binding ? Math.min(binding.sizeBytes, MAX_BYTES) : MAX_BYTES;
  if (!response.body || response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "image/png" ||
    Number(response.headers.get("content-length")) > limit) {
    await response.body?.cancel();
    throw new Error("Invalid screenshot response");
  }
  const reader = response.body.getReader();
  const parts: BlobPart[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw new Error("Screenshot exceeds the preview limit");
      }
      parts.push(new Uint8Array(value));
    }
  } finally {
    reader.releaseLock();
  }

  const png = new Blob(parts, { type: "image/png" });
  const bytes = await png.arrayBuffer();
  const header = new DataView(bytes);
  // Check the PNG signature and the first chunk (IHDR) before handing anything to the browser's decoder.
  if (length < 33 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
    ("sizeBytes" in binding
      ? length !== binding.sizeBytes
      : header.getUint32(16) !== binding.width || header.getUint32(20) !== binding.height)) {
    throw new Error("Screenshot dimensions or format changed");
  }
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  if (!width || !height || width > 8192 || height > 8192 || width * height > 16 * 1024 * 1024) {
    throw new Error("Screenshot dimensions exceed the preview limit");
  }
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (`sha256:${hex}` !== binding.digest) throw new Error("Screenshot digest changed");
  return png;
}
