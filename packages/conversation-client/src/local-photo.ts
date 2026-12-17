import { ATTACHMENT_LIMITS } from "@clarkcant/contracts";

/** Integer pixels in the original image, measured from its top left. */
export interface PhotoRegion { x: number; y: number; width: number; height: number }
export interface PhotoAdjustment { brightness: number; contrast: number; region?: PhotoRegion }
export interface LocalPhoto { source: ImageData; sha256: string }

const MAX_INPUT_BYTES = 8 * 1024 * 1024;
const PREVIEW_EDGE = 1024;
const PNG_DEPTHS: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
};

function fitsPhoto(width: number, height: number): boolean {
  return Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 &&
    width <= 8192 && height <= 8192 && width * height <= 16 * 1024 * 1024;
}

// The browser has no node:zlib.crc32. PNG checksums cover the chunk type and payload.
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

/** A browser may display the first frame of an animation or a partial image despite broken chunks. */
function staticPngSize(buffer: ArrayBuffer): { width: number; height: number } | undefined {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 45 || view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
    view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452) return;
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  const depth = bytes[24]!;
  const color = bytes[25]!;
  if (!fitsPhoto(width, height) || !PNG_DEPTHS[color]?.includes(depth) ||
    bytes[26] !== 0 || bytes[27] !== 0 || bytes[28]! > 1) return;
  let palette = false;
  let dataBytes: number | undefined;
  let previous = "";
  for (let start = 8; start + 12 <= bytes.length;) {
    const size = view.getUint32(start);
    const end = start + 8 + size;
    if (end + 4 > bytes.length) return;
    const kind = String.fromCharCode(...bytes.subarray(start + 4, start + 8));
    if (kind === "acTL" || kind === "fcTL" || kind === "fdAT" || (kind === "IHDR" && start !== 8)) return;
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(kind) ||
      (/^[A-Z]/.test(kind) && !["IHDR", "PLTE", "IDAT", "IEND"].includes(kind))) return;
    let crc = 0xffffffff;
    for (let i = start + 4; i < end; i++) crc = crcTable[(crc ^ bytes[i]!) & 255]! ^ (crc >>> 8);
    if ((~crc >>> 0) !== view.getUint32(end)) return;
    if (kind === "PLTE") {
      if (palette || dataBytes !== undefined || color === 0 || color === 4 || !size ||
        size % 3 !== 0 || size > 768 || (color === 3 && size > 3 * 2 ** depth)) return;
      palette = true;
    }
    if (kind === "IDAT") {
      if ((dataBytes !== undefined && previous !== "IDAT") || (color === 3 && !palette)) return;
      dataBytes = (dataBytes ?? 0) + size;
    }
    if (kind === "IEND") return dataBytes && !size && end + 4 === bytes.length ? { width, height } : undefined;
    previous = kind;
    start = end + 4;
  }
  return;
}

function photoContext(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Image canvas unavailable");
  return context;
}

export async function readLocalPhoto(blob: Blob, signal: AbortSignal): Promise<LocalPhoto> {
  signal.throwIfAborted();
  if (blob.type.split(";")[0]?.trim() !== "image/png" || blob.size > MAX_INPUT_BYTES) {
    throw new Error("Unsupported photo type or size");
  }
  const bytes = await blob.arrayBuffer();
  signal.throwIfAborted();
  const size = staticPngSize(bytes);
  if (!size) throw new Error("Expected a complete, bounded still PNG");
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  signal.throwIfAborted();
  // Decode the same snapshot that passed validation and supplied the digest.
  const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  try {
    signal.throwIfAborted();
    const { width, height } = size;
    if (bitmap.width !== width || bitmap.height !== height) throw new Error("PNG dimensions changed");
    const context = photoContext(width, height);
    try {
      context.drawImage(bitmap, 0, 0);
      const source = context.getImageData(0, 0, width, height);
      const sha256 = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
      return { source, sha256 };
    } finally {
      context.canvas.width = 0;
    }
  } finally {
    bitmap.close();
  }
}

type Pixels = Pick<ImageData, "width" | "height" | "data">;

/** Sample pixel centres in source coordinates so a preview never shifts or widens the edit on export. */
export function photoPixels(source: Pixels, edit: PhotoAdjustment, preview = false): Pixels {
  if (!fitsPhoto(source.width, source.height) || source.data.length !== source.width * source.height * 4) {
    throw new Error("Invalid source pixels");
  }
  const { brightness, contrast, region = { x: 0, y: 0, width: source.width, height: source.height } } = edit;
  if (![brightness, contrast].every((v) => Number.isInteger(v) && Math.abs(v) <= 100)) {
    throw new RangeError("Invalid photo adjustment");
  }
  const { x, y } = region;
  const right = x + region.width;
  const bottom = y + region.height;
  if (![x, y, region.width, region.height].every(Number.isInteger) || x < 0 || y < 0 ||
    right <= x || bottom <= y || right > source.width || bottom > source.height) {
    throw new RangeError("Invalid photo region");
  }
  const scale = preview ? Math.min(1, PREVIEW_EDGE / Math.max(source.width, source.height)) : 1;
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const data = new Uint8ClampedArray(width * height * 4);
  const colors = Uint8ClampedArray.from({ length: 256 }, (_, v) =>
    Math.round((v - 127.5) * (1 + contrast / 100) + 127.5 + brightness * 255 / 100));
  for (let row = 0; row < height; row++) {
    const sy = Math.floor((row + 0.5) * source.height / height);
    for (let col = 0; col < width; col++) {
      const sx = Math.floor((col + 0.5) * source.width / width);
      const from = (sy * source.width + sx) * 4;
      const to = (row * width + col) * 4;
      const alpha = source.data[from + 3]!;
      const apply = alpha && sx >= x && sx < right && sy >= y && sy < bottom;
      for (let channel = 0; channel < 3; channel++) {
        const value = source.data[from + channel]!;
        data[to + channel] = apply ? colors[value]! : value;
      }
      data[to + 3] = alpha;
    }
  }
  return { width, height, data };
}

export function adjustPhoto(source: ImageData, edit: PhotoAdjustment): ImageData {
  const { data, width, height } = photoPixels(source, edit);
  return new ImageData(data, width, height);
}

export function previewPhoto(source: ImageData, edit: PhotoAdjustment): ImageData {
  const { data, width, height } = photoPixels(source, edit, true);
  return new ImageData(data, width, height);
}

export async function exportPhoto(image: ImageData): Promise<Blob> {
  if (!fitsPhoto(image.width, image.height)) throw new Error("Invalid export dimensions");
  const context = photoContext(image.width, image.height);
  try {
    context.putImageData(image, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => context.canvas.toBlob(resolve, "image/png"));
    if (!png?.size || png.type !== "image/png" || png.size > ATTACHMENT_LIMITS.maxBytes) {
      throw new Error("Could not export a bounded PNG");
    }
    return png;
  } finally {
    context.canvas.width = 0;
  }
}

export function editedPhotoName(filename: string): string {
  const leaf = filename.split(/[\\/]/u).at(-1)?.trim() ?? "";
  // Leave space for the suffix even on filesystems with a 255-byte limit and four-byte characters.
  const base = leaf.replace(/\.[^.]*$/u, "").replace(/[^\p{L}\p{M}\p{N} _-]+/gu, "-").replace(/^[- ]+|[- ]+$/gu, "");
  const stem = [...base].slice(0, 60).join("") || "photo";
  const name = stem + "-edited.png";
  return name.toLowerCase() === leaf.toLowerCase() ? "photo-edited.png" : name;
}
