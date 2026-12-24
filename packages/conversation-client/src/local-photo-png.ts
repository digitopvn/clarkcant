import { ATTACHMENT_LIMITS, MAX_PHOTO_EDGE, MAX_PHOTO_PIXELS } from "@clarkcant/contracts";

// Canvas stores premultiplied colors. Read and write PNG scanlines directly so even
// alpha 0 and 1 retain the original RGB bytes outside the selection.
export type Pixels = Pick<ImageData, "width" | "height" | "data">;
/** What a message can carry, so an edited copy can always be opened again. */
export const MAX_FILE_BYTES = ATTACHMENT_LIMITS.maxBytes;
export const MAX_EDGE = MAX_PHOTO_EDGE;
export const MAX_PIXELS = MAX_PHOTO_PIXELS;
/** A small file can say that it is any size. A larger picture than this is not handed to the browser to be made smaller. */
const MAX_READ_PIXELS = 4 * MAX_PHOTO_PIXELS;
const signature = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const srgbChromaticities = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000];

export function fitsPhoto(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
    width <= MAX_EDGE && height <= MAX_EDGE && width * height <= MAX_PIXELS;
}

const UNREADABLE = "Expected a complete, bounded 8-bit still PNG";
function invalid(): never {
  throw new Error(UNREADABLE);
}

/**
 * A complete still PNG that is not read here byte for byte: it has a color profile or a camera's notes, is stored another
 * way, or is larger than an edit holds. Only a browser turns it into the colors it shows.
 */
export class ManagedPngError extends Error {
  constructor() {
    super(UNREADABLE);
  }
}

/** What is shown is fine, and as a PNG it would be larger than a file may be. */
export class PngTooLargeError extends Error {
  constructor() {
    super("PNG exceeds export limit");
  }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = crcTable[(crc ^ bytes[i]!) & 255]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

function parsePng(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 45 || bytes.length > MAX_FILE_BYTES || !signature.every((v, i) => bytes[i] === v) ||
    view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) invalid();
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const color = bytes[25]!;
  const channels = [1, 0, 3, 1, 2, 0, 4][color];
  const depth = bytes[24]!;
  const interlaced = bytes[28]!;
  if (!width || !height || width * height > MAX_READ_PIXELS || !channels || ![1, 2, 4, 8, 16].includes(depth) ||
    bytes[26] !== 0 || bytes[27] !== 0 || interlaced > 1) invalid();

  let palette: Uint8Array | undefined;
  let transparency: Uint8Array | undefined;
  const profiles = new Set<string>();
  // Coalesce into one bounded buffer even if the source splits IDAT into tiny chunks.
  const compressed = new Uint8Array(bytes.length);
  let length: number | undefined;
  let managed = depth !== 8 || interlaced === 1 || !fitsPhoto(width, height);
  let previous = "";
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = view.getUint32(start);
    const pos = start + 8;
    const end = pos + size;
    if (end + 4 > bytes.length || crc32(bytes, start + 4, end) !== view.getUint32(end)) invalid();
    const kind = String.fromCharCode(...bytes.subarray(start + 4, pos));
    const chunk = bytes.subarray(pos, end);
    switch (kind) {
      case "IHDR":
        if (start !== 8) invalid();
        break;
      case "sRGB": case "gAMA": case "cHRM": case "cICP":
        if (profiles.has(kind) || palette || length !== undefined) invalid();
        if (kind === "sRGB" && chunk[0]! > 3) invalid();
        if (size !== { sRGB: 1, gAMA: 4, cHRM: 32, cICP: 4 }[kind]) invalid();
        // Any other color space than sRGB is the browser's to read.
        if ((kind === "gAMA" && view.getUint32(pos) !== 45455) || (kind === "cICP" && view.getUint32(pos) !== 0x010d0001) ||
          (kind === "cHRM" && srgbChromaticities.some((v, i) => view.getUint32(pos + i * 4) !== v))) managed = true;
        profiles.add(kind);
        break;
      case "PLTE":
        if (palette || transparency || length !== undefined || color === 0 || color === 4 ||
          !size || size % 3 !== 0 || size > 768) invalid();
        palette = chunk;
        break;
      case "tRNS":
        if (transparency || length !== undefined || color === 4 || color === 6 ||
          (color === 3 ? !palette || !size || size > palette.length / 3 :
            size !== channels * 2 || (depth === 8 && chunk.some((v, i) => i % 2 === 0 && v !== 0)))) invalid();
        transparency = chunk;
        break;
      case "IDAT":
        if ((length !== undefined && previous !== "IDAT") || (color === 3 && !palette)) invalid();
        compressed.set(chunk, length ?? 0);
        length = (length ?? 0) + size;
        break;
      case "IEND":
        if (!length || size !== 0 || end + 4 !== bytes.length) invalid();
        if (managed) throw new ManagedPngError();
        return { width, height, color, channels, palette, transparency, compressed: compressed.subarray(0, length) };
      case "iCCP": case "eXIf":
        managed = true;
        break;
      default:
        // Drop passive metadata. Refuse animation and unsupported color information.
        if (!["pHYs", "tEXt", "zTXt", "iTXt", "tIME", "bKGD", "hIST", "sPLT"].includes(kind)) invalid();
    }
    previous = kind;
    start = end + 4;
  }
  return invalid();
}

async function inflateRows(compressed: Uint8Array<ArrayBuffer>, expected: number, signal: AbortSignal) {
  const rows = new Uint8Array(expected);
  let sent = 0;
  let received = 0;
  // Feed small pieces so one native inflate call cannot expand an entire compressed bomb
  // before the output count is checked. Throwing from write cancels the upstream stream.
  const input = new ReadableStream<BufferSource>({
    pull(controller) {
      controller.enqueue(compressed.subarray(sent, sent + 1024));
      sent += 1024;
      if (sent >= compressed.length) controller.close();
    },
  });
  await input.pipeThrough(new DecompressionStream("deflate")).pipeTo(new WritableStream<Uint8Array>({
    write(chunk) {
      if (received + chunk.length > expected) invalid();
      rows.set(chunk, received);
      received += chunk.length;
    },
  }), { signal });
  if (received !== expected) invalid();
  return rows;
}

function paeth(left: number, up: number, corner: number): number {
  const a = Math.abs(up - corner);
  const b = Math.abs(left - corner);
  const c = Math.abs(left + up - 2 * corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

/** Reverse PNG filters modulo 256 before expanding any palette or alpha samples. */
export async function decodePhotoPng(buffer: ArrayBuffer, signal: AbortSignal): Promise<Pixels> {
  signal.throwIfAborted();
  const { width, height, color, channels, palette, transparency, compressed } = parsePng(buffer);
  const stride = 1 + width * channels;
  const rows = await inflateRows(compressed, height * stride, signal);
  signal.throwIfAborted();
  const data = new Uint8ClampedArray(width * height * 4);
  let out = 0;
  for (let row = 0; row < rows.length; row += stride) {
    const filter = rows[row]!;
    if (filter > 4) invalid();
    for (let i = row + 1; filter && i < row + stride; i++) {
      const left = i > row + channels ? rows[i - channels]! : 0;
      const up = row ? rows[i - stride]! : 0;
      const corner = row && i > row + channels ? rows[i - stride - channels]! : 0;
      rows[i] = rows[i]! + (filter === 1 ? left : filter === 2 ? up :
        filter === 3 ? (left + up) >>> 1 : paeth(left, up, corner));
    }
    if (color === 6) {
      data.set(rows.subarray(row + 1, row + stride), out);
      out += width * 4;
      continue;
    }
    for (let i = row + 1; i < row + stride; i += channels) {
      const value = rows[i]!;
      if (color === 3) {
        if (!palette || value * 3 >= palette.length) invalid();
        data[out++] = palette[value * 3]!;
        data[out++] = palette[value * 3 + 1]!;
        data[out++] = palette[value * 3 + 2]!;
        data[out++] = transparency?.[value] ?? 255;
      } else if (color === 2) {
        const green = rows[i + 1]!;
        const blue = rows[i + 2]!;
        data[out++] = value;
        data[out++] = green;
        data[out++] = blue;
        data[out++] = transparency?.[1] === value && transparency[3] === green && transparency[5] === blue ? 0 : 255;
      } else {
        data[out++] = value;
        data[out++] = value;
        data[out++] = value;
        data[out++] = color === 4 ? rows[i + 1]! : transparency?.[1] === value ? 0 : 255;
      }
    }
  }
  return { width, height, data };
}

function pngChunk(kind: string, data: Uint8Array) {
  const bytes = new Uint8Array(12 + data.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, data.length);
  bytes.set(new TextEncoder().encode(kind), 4);
  bytes.set(data, 8);
  view.setUint32(8 + data.length, crc32(bytes, 4, 8 + data.length));
  return bytes;
}

export async function encodePhotoPng({ width, height, data }: Pixels): Promise<Blob> {
  if (!fitsPhoto(width, height) || data.length !== width * height * 4) invalid();
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 6], 8);
  const parts = [signature, pngChunk("IHDR", header), pngChunk("sRGB", Uint8Array.of(0))];
  const end = pngChunk("IEND", new Uint8Array());
  let total = parts.reduce((n, chunk) => n + chunk.length, end.length);
  const stride = 1 + width * 4;
  let row = 0;
  const input = new ReadableStream<BufferSource>({
    pull(controller) {
      const count = Math.min(height - row, Math.ceil(65536 / stride));
      const rows = new Uint8Array(count * stride);
      for (let i = 0; i < count; i++, row++) {
        // Each row starts with a zero filter byte, followed by unmodified straight RGBA.
        rows.set(data.subarray(row * width * 4, (row + 1) * width * 4), i * stride + 1);
      }
      controller.enqueue(rows);
      if (row === height) controller.close();
    },
  });
  await input.pipeThrough(new CompressionStream("deflate")).pipeTo(new WritableStream<Uint8Array>({
    write(chunk) {
      total += chunk.length + 12;
      if (total > MAX_FILE_BYTES) throw new PngTooLargeError();
      parts.push(pngChunk("IDAT", chunk));
    },
  }));
  return new Blob([...parts, end], { type: "image/png" });
}
