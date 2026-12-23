import { crc32, deflateSync } from "node:zlib";

import type { ImageRegion } from "@clarkcant/contracts";

function chunk(kind: string, data: Uint8Array): Buffer {
  const bytes = Buffer.alloc(12 + data.length);
  bytes.writeUInt32BE(data.length, 0);
  bytes.write(kind, 4, "latin1");
  bytes.set(data, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, 8 + data.length)), 8 + data.length);
  return bytes;
}

/** An 8-bit grayscale PNG of the whole picture: white inside the marked area, black everywhere else. */
export function maskPng(size: { width: number; height: number }, region: ImageRegion): Uint8Array {
  const { width, height } = size;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  // Each row is one filter byte (none) and one byte per pixel.
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = region.y; y < region.y + region.height; y++) {
    const start = y * (width + 1) + 1 + region.x;
    rows.fill(255, start, start + region.width);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", new Uint8Array()),
  ]);
}
