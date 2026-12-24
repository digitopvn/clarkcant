/**
 * The start of a camera's photo and of a picture saved from a page: what says their kind, size and which way is up, with
 * no picture after it. Enough for a node, which never draws one.
 */

function exif(orientation: number, little: boolean): Buffer {
  const block = Buffer.alloc(26);
  block.write(little ? "II" : "MM", 0, "latin1");
  const [u16, u32] = little ? [block.writeUInt16LE.bind(block), block.writeUInt32LE.bind(block)] : [block.writeUInt16BE.bind(block), block.writeUInt32BE.bind(block)];
  u16(42, 2);
  u32(8, 4);
  u16(1, 8);
  u16(0x0112, 10);
  u16(3, 12);
  u32(1, 14);
  u16(orientation, 18);
  return block;
}

const be16 = (value: number): Buffer => Buffer.from([value >> 8, value & 0xff]);

/** A JPEG of this size as its sensor lay, with a note of which way is up when one is given. */
export function jpegHead(width: number, height: number, orientation?: number, little = false): Buffer {
  const note = orientation === undefined ? Buffer.alloc(0) : Buffer.concat([Buffer.from("Exif\0\0", "latin1"), exif(orientation, little)]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...(note.length ? [Buffer.from([0xff, 0xe1]), be16(note.length + 2), note] : []),
    Buffer.from([0xff, 0xc0]), be16(17), Buffer.from([8]), be16(height), be16(width), Buffer.alloc(10),
    Buffer.from([0xff, 0xda, 0, 2]), Buffer.alloc(16),
  ]);
}

function riff(...chunks: [name: string, data: Buffer][]): Buffer {
  const body = Buffer.concat(chunks.flatMap(([name, data]) => {
    const size = Buffer.alloc(4);
    size.writeUInt32LE(data.length);
    return [Buffer.from(name, "latin1"), size, data, Buffer.alloc(data.length % 2)];
  }));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length + 4);
  return Buffer.concat([Buffer.from("RIFF", "latin1"), size, Buffer.from("WEBP", "latin1"), body]);
}

/** A WebP of this size in one of the three ways one can start. */
export function webpHead(kind: "lossy" | "lossless" | "extended", width: number, height: number, orientation?: number): Buffer {
  const frame = Buffer.alloc(14);
  frame.set([0x9d, 0x01, 0x2a], 3);
  frame.writeUInt16LE(width, 6);
  frame.writeUInt16LE(height, 8);
  if (kind === "lossy") return riff(["VP8 ", frame]);
  if (kind === "lossless") {
    const stream = Buffer.alloc(9);
    stream[0] = 0x2f;
    stream.writeUInt32LE(((height - 1) << 14 | (width - 1)) >>> 0, 1);
    return riff(["VP8L", stream]);
  }
  const head = Buffer.alloc(10);
  head.writeUIntLE(width - 1, 4, 3);
  head.writeUIntLE(height - 1, 7, 3);
  return riff(["VP8X", head], ["VP8 ", frame], ...(orientation === undefined ? [] : [["EXIF", exif(orientation, true)] as [string, Buffer]]));
}
