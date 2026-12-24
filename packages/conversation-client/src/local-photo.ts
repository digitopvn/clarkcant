import { fitPhoto } from "@clarkcant/contracts";

import { decodePhotoPng, encodePhotoPng, fitsPhoto, ManagedPngError, MAX_FILE_BYTES, PngTooLargeError, type Pixels } from "./local-photo-png.ts";
import type { PhotoFill } from "./local-photo-removal.ts";

/** Integer pixels in the original image, measured from its top left. */
export interface PhotoRegion { x: number; y: number; width: number; height: number }
/** `saturation` is there once the colors were changed. A version from before there was one has none. */
export interface PhotoAdjustment { brightness: number; contrast: number; saturation?: number; region?: PhotoRegion }
export interface LocalPhoto {
  source: ImageData;
  sha256: string;
  /** The file's own kind when the browser read it: these are the colors it shows, and not the file's own pixels. */
  converted?: "image/png" | "image/jpeg" | "image/webp";
}

const PREVIEW_EDGE = 1024;
const JPEG = "image/jpeg";
export const MAX_PHOTO_FILLS = 8;
type Layer = PhotoAdjustment & { fill?: PhotoFill };

export async function readLocalPhoto(blob: Blob, signal: AbortSignal): Promise<LocalPhoto> {
  signal.throwIfAborted();
  if (blob.type.split(";")[0]?.trim() !== "image/png" || blob.size > MAX_FILE_BYTES) {
    throw new Error("Unsupported photo type or size");
  }
  const bytes = await blob.arrayBuffer();
  signal.throwIfAborted();
  // Hash the exact file, including metadata, before working on a separate RGBA buffer.
  const { data, width, height } = await decodePhotoPng(bytes, signal);
  const sha256 = await digestOf(bytes);
  signal.throwIfAborted();
  return { source: new ImageData(data, width, height), sha256 };
}

async function digestOf(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Whether a WebP file holds a moving picture, by the flag in its extended header. */
async function moves(blob: Blob): Promise<boolean> {
  const head = new Uint8Array(await blob.slice(0, 21).arrayBuffer());
  return String.fromCharCode(...head.subarray(12, 16)) === "VP8X" && ((head[20] ?? 0) & 2) !== 0;
}

/**
 * A picture to work on. A plain PNG is read byte for byte. What a camera or a tablet's screenshot makes, a JPEG or a PNG
 * with a color profile, a WebP saved from a page, or a PNG larger than an edit holds, is read by the browser as it shows it: the right way up, in sRGB, and no larger than an edit holds.
 */
export async function openPicture(blob: Blob, signal: AbortSignal): Promise<LocalPhoto> {
  const type = blob.type.split(";")[0]?.trim();
  if (type === "image/webp" && await moves(blob)) throw new Error("Unsupported animated photo");
  if (type !== JPEG && type !== "image/webp") {
    try {
      return await readLocalPhoto(blob, signal);
    } catch (cause) {
      if (!(cause instanceof ManagedPngError)) throw cause;
    }
  }
  const bytes = await blob.arrayBuffer();
  const sha256 = await digestOf(bytes);
  // By its first byte, as the browser reads it, and not by a name that may be wrong.
  const [first] = new Uint8Array(bytes);
  const converted = first === 0x89 ? "image/png" : first === 0xff ? JPEG : "image/webp";
  const picture = await createImageBitmap(blob);
  try {
    signal.throwIfAborted();
    const { width, height } = fitPhoto(picture.width, picture.height);
    const context = new OffscreenCanvas(width, height).getContext("2d");
    if (!context) throw new Error("Cannot read this picture");
    context.drawImage(picture, 0, 0, width, height);
    return { source: context.getImageData(0, 0, width, height), sha256, converted };
  } finally {
    picture.close();
  }
}

/** The largest square of what is shown, around the marked area when there is one. */
export function squareOf(view: PhotoRegion, around: PhotoRegion = view): PhotoRegion {
  const side = Math.min(view.width, view.height);
  const start = (from: number, length: number, at: number, extent: number): number =>
    Math.max(from, Math.min(from + length - side, Math.round(at + (extent - side) / 2)));
  return { x: start(view.x, view.width, around.x, around.width), y: start(view.y, view.height, around.y, around.height), width: side, height: side };
}

/** The part of an area that is shown, or nothing when none of it is. */
export function shownPart(area: PhotoRegion, view: PhotoRegion): PhotoRegion | undefined {
  const x = Math.max(area.x, view.x);
  const y = Math.max(area.y, view.y);
  const width = Math.min(area.x + area.width, view.x + view.width) - x;
  const height = Math.min(area.y + area.height, view.y + view.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

export const sameArea = (one: PhotoRegion | undefined, other: PhotoRegion | undefined): boolean =>
  one === other || (!!one && !!other && one.x === other.x && one.y === other.y && one.width === other.width && one.height === other.height);

/**
 * Sample pixel centres in source coordinates so a preview never shifts or widens the edit on export.
 * `view` is the part to draw. Areas and patches stay in the original's own coordinates, whatever part that is.
 */
export function photoPixels(
  source: Pixels, edit: Layer, preview = false, view: PhotoRegion = { x: 0, y: 0, width: source.width, height: source.height },
): Pixels {
  if (!fitsPhoto(source.width, source.height) || source.data.length !== source.width * source.height * 4) {
    throw new Error("Invalid source pixels");
  }
  checkArea(source, view);
  const scale = preview ? Math.min(1, PREVIEW_EDGE / Math.max(view.width, view.height)) : 1;
  const width = Math.max(1, Math.round(view.width * scale));
  const height = Math.max(1, Math.round(view.height * scale));
  const image = { width, height, data: new Uint8ClampedArray(width * height * 4) };
  const layers = [edit];
  for (let fill = edit.fill; fill; fill = fill.edit.fill) {
    if (layers.length > MAX_PHOTO_FILLS) throw new RangeError("Too many photo layers");
    layers.push(fill.edit);
  }
  // Reuse one sampled buffer. Comparing and undoing never reconstruct a full-size image per layer.
  for (const layer of layers.reverse()) drawLayer(source, image, layer, view);
  return image;
}

function checkArea(source: Pixels, { x, y, width, height }: PhotoRegion): void {
  if (![x, y, width, height].every(Number.isInteger) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
    x + width > source.width || y + height > source.height) {
    throw new RangeError("Invalid photo region");
  }
}

function drawLayer(source: Pixels, image: Pixels, edit: Layer, view: PhotoRegion): void {
  const { brightness, contrast, saturation = 0, fill, region = { x: 0, y: 0, width: source.width, height: source.height } } = edit;
  if (![brightness, contrast, saturation].every((v) => Number.isInteger(v) && Math.abs(v) <= 100)) {
    throw new RangeError("Invalid photo adjustment");
  }
  checkArea(source, region);
  const { x, y } = region;
  const right = x + region.width;
  const bottom = y + region.height;
  const { width, height, data } = image;
  const patch = fill?.region;
  const colors = Uint8ClampedArray.from({ length: 256 }, (_, v) =>
    Math.round((v - 127.5) * (1 + contrast / 100) + 127.5 + brightness * 255 / 100));
  for (let row = 0; row < height; row++) {
    const sy = view.y + Math.floor((row + 0.5) * view.height / height);
    for (let col = 0; col < width; col++) {
      const sx = view.x + Math.floor((col + 0.5) * view.width / width);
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
      if (apply && saturation) {
        // How far a color is from the gray that looks as bright. At -100 only that gray is left.
        const gray = 0.2126 * data[to]! + 0.7152 * data[to + 1]! + 0.0722 * data[to + 2]!;
        for (let channel = 0; channel < 3; channel++) data[to + channel] = gray + (data[to + channel]! - gray) * (1 + saturation / 100);
      }
      data[to + 3] = alpha;
    }
  }
}

export function adjustPhoto(source: ImageData, edit: Layer, view?: PhotoRegion): ImageData {
  const { data, width, height } = photoPixels(source, edit, false, view);
  return new ImageData(data, width, height);
}

export function previewPhoto(source: ImageData, edit: Layer, view?: PhotoRegion): ImageData {
  const { data, width, height } = photoPixels(source, edit, true, view);
  return new ImageData(data, width, height);
}

export function cropPixels(image: Pixels, { x, y, width, height }: PhotoRegion): Pixels["data"] {
  const patch = new Uint8ClampedArray(width * height * 4);
  for (let row = 0; row < height; row++) {
    const from = ((y + row) * image.width + x) * 4;
    patch.set(image.data.subarray(from, from + width * 4), row * width * 4);
  }
  return patch;
}

/** One area of a version as a picture of its own, in the original's own pixels. */
export function cropPhoto(source: Pixels, edit: Layer, region: PhotoRegion): Pixels {
  return photoPixels(source, edit, false, region);
}

/**
 * A version as a file. A PNG keeps every pixel, and of a camera's photo it is several times larger than the photo was. One
 * that would be larger than a file may be is a JPEG instead, unless parts of it can be seen through.
 */
export async function exportPhoto(image: Pixels): Promise<Blob> {
  const { width, height, data } = image;
  try {
    return await encodePhotoPng(image);
  } catch (cause) {
    if (!(cause instanceof PngTooLargeError)) throw cause;
    for (let at = 3; at < data.length; at += 4) if (data[at] !== 255) throw cause;
  }
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Cannot write this picture");
  context.putImageData(new ImageData(data, width, height), 0, 0);
  const file = await canvas.convertToBlob({ type: JPEG, quality: 0.92 });
  if (file.type !== JPEG || file.size > MAX_FILE_BYTES) throw new Error("Cannot write this picture");
  return file;
}

export function editedPhotoName(filename: string, what: "edited" | "crop" = "edited", type = "image/png"): string {
  const leaf = filename.split(/[\\/]/u).at(-1)?.trim() ?? "";
  // Leave space for the suffix even on filesystems with a 255-byte limit and four-byte characters.
  const base = leaf.replace(/\.[^.]*$/u, "").replace(/[^\p{L}\p{M}\p{N} _-]+/gu, "-").replace(/^[- ]+|[- ]+$/gu, "");
  const stem = [...base].slice(0, 60).join("") || "photo";
  const ending = `-${what}.${type === JPEG ? "jpg" : "png"}`;
  const name = stem + ending;
  return name.toLowerCase() === leaf.toLowerCase() ? `photo${ending}` : name;
}
