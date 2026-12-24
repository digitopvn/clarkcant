import { crc32, deflateSync } from "node:zlib";

import { nowInstant } from "@clarkcant/contracts";
import { insertAttachment, type Database } from "@clarkcant/storage";

import { attachmentRefFromRecord } from "../../src/attachments.ts";
import { writeBlob } from "../../src/blobs.ts";

export function storeSelectionFile(
  { db, dataDir, principalId, conversationId }: { db: Database; dataDir: string; principalId: string; conversationId: string },
  id: string, bytes: Buffer, extension: "png" | "txt" = "png", filename = `${id}.${extension}`,
) {
  const blob = writeBlob({ dataDir, bytes, extension });
  const record = {
    attachmentId: `att_${id}`, principalId, conversationId, filename,
    mime: extension === "png" ? "image/png" : "text/plain", kind: extension === "png" ? "image" : "text",
    sizeBytes: bytes.length, sha256: blob.digest, blobPath: blob.blobPath, createdAt: nowInstant(),
  };
  insertAttachment(db, record);
  return attachmentRefFromRecord(record);
}

export function chunk(name: string, data: Buffer) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(name, 4);
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
  return result;
}

// A real grayscale PNG. Changing compression changes the file digest while preserving every pixel.
export function png(shade: number, level = 0, size = 32) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  const pixels = Buffer.alloc(size * (size + 1));
  for (let y = 0; y < size; y++) {
    const row = y * (size + 1);
    pixels.fill(shade, row + 1, row + 1 + size / 2);
  }
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(pixels, { level })), chunk("IEND", Buffer.alloc(0)),
  ]);
}
