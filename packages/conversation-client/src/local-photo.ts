import { decodePhotoPng, encodePhotoPng, fitsPhoto, MAX_INPUT_BYTES, type Pixels } from "./local-photo-png.ts";
import type { PhotoFill } from "./local-photo-removal.ts";

/** Integer pixels in the original image, measured from its top left. */
export interface PhotoRegion { x: number; y: number; width: number; height: number }
export interface PhotoAdjustment { brightness: number; contrast: number; region?: PhotoRegion }
export interface LocalPhoto { source: ImageData; sha256: string }

const PREVIEW_EDGE = 1024;
export const MAX_PHOTO_FILLS = 8;
type Layer = PhotoAdjustment & { fill?: PhotoFill };

export async function readLocalPhoto(blob: Blob, signal: AbortSignal): Promise<LocalPhoto> {
  signal.throwIfAborted();
  if (blob.type.split(";")[0]?.trim() !== "image/png" || blob.size > MAX_INPUT_BYTES) {
    throw new Error("Unsupported photo type or size");
  }
  const bytes = await blob.arrayBuffer();
  signal.throwIfAborted();
  // Hash the exact file, including metadata, before working on a separate RGBA buffer.
  const { data, width, height } = await decodePhotoPng(bytes, signal);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  signal.throwIfAborted();
  const sha256 = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { source: new ImageData(data, width, height), sha256 };
}

/** Sample pixel centres in source coordinates so a preview never shifts or widens the edit on export. */
export function photoPixels(source: Pixels, edit: Layer, preview = false): Pixels {
  if (!fitsPhoto(source.width, source.height) || source.data.length !== source.width * source.height * 4) {
    throw new Error("Invalid source pixels");
  }
  const scale = preview ? Math.min(1, PREVIEW_EDGE / Math.max(source.width, source.height)) : 1;
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  const image = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const layers = [edit];
  for (let fill = edit.fill; fill; fill = fill.edit.fill) {
    if (layers.length > MAX_PHOTO_FILLS) throw new RangeError("Too many photo layers");
    layers.push(fill.edit);
  }
  // Reuse one sampled buffer. Comparing and undoing never reconstruct a full-size image per layer.
  for (const layer of layers.reverse()) drawLayer(source, image, layer);
  return image;
}

function drawLayer(source: Pixels, image: Pixels, edit: Layer): void {
  const { brightness, contrast, fill, region = { x: 0, y: 0, width: source.width, height: source.height } } = edit;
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
  const { width, height, data } = image;
  const patch = fill?.region;
  const colors = Uint8ClampedArray.from({ length: 256 }, (_, v) =>
    Math.round((v - 127.5) * (1 + contrast / 100) + 127.5 + brightness * 255 / 100));
  for (let row = 0; row < height; row++) {
    const sy = Math.floor((row + 0.5) * source.height / height);
    for (let col = 0; col < width; col++) {
      const sx = Math.floor((col + 0.5) * source.width / width);
      const to = (row * width + col) * 4;
      let from = fill ? to : (sy * source.width + sx) * 4;
      let pixels = fill ? data : source.data;
      if (patch && fill && sx >= patch.x && sx < patch.x + patch.width && sy >= patch.y && sy < patch.y + patch.height) {
        from = ((sy - patch.y) * patch.width + sx - patch.x) * 4;
        pixels = fill.patch;
      }
      const alpha = pixels[from + 3]!;
      const apply = alpha && sx >= x && sx < right && sy >= y && sy < bottom;
      for (let channel = 0; channel < 3; channel++) {
        const value = pixels[from + channel]!;
        data[to + channel] = apply ? colors[value]! : value;
      }
      data[to + 3] = alpha;
    }
  }
}

export function adjustPhoto(source: ImageData, edit: Layer): ImageData {
  const { data, width, height } = photoPixels(source, edit);
  return new ImageData(data, width, height);
}

export function previewPhoto(source: ImageData, edit: Layer): ImageData {
  const { data, width, height } = photoPixels(source, edit, true);
  return new ImageData(data, width, height);
}

export function exportPhoto(image: ImageData): Promise<Blob> {
  return encodePhotoPng(image);
}

export function editedPhotoName(filename: string): string {
  const leaf = filename.split(/[\\/]/u).at(-1)?.trim() ?? "";
  // Leave space for the suffix even on filesystems with a 255-byte limit and four-byte characters.
  const base = leaf.replace(/\.[^.]*$/u, "").replace(/[^\p{L}\p{M}\p{N} _-]+/gu, "-").replace(/^[- ]+|[- ]+$/gu, "");
  const stem = [...base].slice(0, 60).join("") || "photo";
  const name = stem + "-edited.png";
  return name.toLowerCase() === leaf.toLowerCase() ? "photo-edited.png" : name;
}
