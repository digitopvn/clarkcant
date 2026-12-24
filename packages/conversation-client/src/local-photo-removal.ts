import { MAX_PHOTO_FILLS, photoPixels, type PhotoAdjustment, type PhotoRegion } from "./local-photo.ts";
import { fitsPhoto, type Pixels } from "./local-photo-png.ts";

export interface PhotoRevision extends PhotoAdjustment {
  id: string;
  /** The part of the picture this version shows, in the original's own pixels. What is outside is kept, not shown. */
  crop?: PhotoRegion;
  fill?: PhotoFill;
}

export interface RemovalInput {
  originalSha256: string;
  revision: number;
  edit: PhotoRevision;
  region: PhotoRegion;
}

export interface PhotoFill extends RemovalInput {
  provider: "local-edge-fill@1" | "image-service";
  /** The request an image service made this patch for. Absent when this device filled the area itself. */
  requestId?: string;
  /** The part that service was sent, when that was not the whole picture. */
  part?: PhotoRegion;
  inputSha256: string;
  outputSha256: string;
  patch: Pixels["data"];
}

export interface RemovalRequest {
  id: string;
  source: Pixels;
  adjustment: PhotoAdjustment & { fill?: PhotoFill };
  region: PhotoRegion;
}

export type RemovalOutput = Pick<PhotoFill, "inputSha256" | "outputSha256" | "patch"> & { id: string };

export const MAX_REMOVAL_PIXELS = 1024 * 1024;
const MAX_HISTORY_BYTES = 16 * 1024 * 1024;

/** Include undo, redo and any input reachable only from a late result. Slider edits can share a patch. */
export function removalFitsHistory(edits: readonly PhotoRevision[], region: PhotoRegion): boolean {
  const seen = new Set<PhotoFill>();
  let bytes = region.width * region.height * 4;
  for (const edit of edits) {
    for (let fill = edit.fill; fill && !seen.has(fill); fill = fill.edit.fill) {
      seen.add(fill);
      bytes += fill.patch.byteLength;
      if (seen.size >= MAX_PHOTO_FILLS || bytes > MAX_HISTORY_BYTES) return false;
    }
  }
  return bytes <= MAX_HISTORY_BYTES;
}

export function validRemoval(source: Pixels, region: PhotoRegion): boolean {
  const { x, y, width, height } = region;
  return fitsPhoto(source.width, source.height) && source.data.length === source.width * source.height * 4 &&
    [x, y, width, height].every(Number.isInteger) && x >= 0 && y >= 0 && width > 0 && height > 0 &&
    x + width <= source.width && y + height <= source.height && width * height <= MAX_REMOVAL_PIXELS &&
    (width < source.width || height < source.height);
}

/**
 * Interpolate from the nearest intact edges of the marked rectangle. Each pair of opposing
 * edges predicts a linear ramp. Weight by proximity so a narrow mark follows its longer sides.
 * Work in premultiplied color to keep transparent border pixels from bleeding hidden RGB.
 */
export function fillMarkedArea(source: Pixels, region: PhotoRegion): Pixels["data"] {
  if (!validRemoval(source, region)) throw new RangeError("Select part of the image");
  const { x, y, width, height } = region;
  const { data, width: stride } = source;
  const patch = new Uint8ClampedArray(width * height * 4);
  const left = x > 0;
  const right = x + width < stride;
  const top = y > 0;
  const bottom = y + height < source.height;
  for (let row = 0; row < height; row++) {
    const l = ((y + row) * stride + x - 1) * 4;
    const r = l + (width + 1) * 4;
    const above = top ? row + 1 : Infinity;
    const below = bottom ? height - row : Infinity;
    const vertical = 1 / Math.min(above, below) ** 2;
    const tWeight = top ? vertical * (bottom ? below / (height + 1) : 1) : 0;
    const bWeight = vertical - tWeight;
    for (let col = 0; col < width; col++) {
      const t = ((y - 1) * stride + x + col) * 4;
      const b = t + (height + 1) * stride * 4;
      const across = left ? col + 1 : Infinity;
      const remaining = right ? width - col : Infinity;
      const horizontal = 1 / Math.min(across, remaining) ** 2;
      const lWeight = left ? horizontal * (right ? remaining / (width + 1) : 1) : 0;
      const rWeight = horizontal - lWeight;
      const la = left ? lWeight * data[l + 3]! : 0;
      const ra = right ? rWeight * data[r + 3]! : 0;
      const ta = top ? tWeight * data[t + 3]! : 0;
      const ba = bottom ? bWeight * data[b + 3]! : 0;
      const alpha = la + ra + ta + ba;
      const offset = (row * width + col) * 4;
      patch[offset + 3] = alpha / (horizontal + vertical);
      if (!patch[offset + 3]) continue;
      for (let c = 0; c < 3; c++) {
        patch[offset + c] = ((la && la * data[l + c]!) + (ra && ra * data[r + c]!) +
          (ta && ta * data[t + c]!) + (ba && ba * data[b + c]!)) / alpha;
      }
    }
  }
  return patch;
}

function overlay(image: Pixels, region: PhotoRegion, patch: Uint8ClampedArray): void {
  const { x, y, width, height } = region;
  if (!validRemoval(image, region) || patch.length !== width * height * 4) throw new Error("Invalid removal patch");
  const stride = width * 4;
  for (let row = 0; row < height; row++) {
    image.data.set(patch.subarray(row * stride, (row + 1) * stride), ((y + row) * image.width + x) * 4);
  }
}

/** SHA-256 over the pixels themselves, so two encodings of the same picture read as the same version. */
export async function digestPixels(image: Pixels): Promise<string> {
  const result = await crypto.subtle.digest("SHA-256", image.data);
  return Array.from(new Uint8Array(result), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** What a filled version starts with: its levels are in the pixels already, and it shows the same part of the picture. */
export const filledFrom = ({ crop }: PhotoRevision): Pick<PhotoRevision, "brightness" | "contrast" | "crop"> => ({ brightness: 0, contrast: 0, ...(crop && { crop }) });

/** One filled version: the marked pixels, laid over exactly the version they were made from. */
export async function fillRevision(
  source: Pixels, id: string, input: RemovalInput, made: Pick<PhotoFill, "provider" | "requestId" | "part" | "patch">,
): Promise<PhotoRevision & { fill: PhotoFill }> {
  const image = photoPixels(source, input.edit);
  const inputSha256 = await digestPixels(image);
  overlay(image, input.region, made.patch);
  return { ...filledFrom(input.edit), id, fill: { ...input, ...made, inputSha256, outputSha256: await digestPixels(image) } };
}

export async function removeMarkedObject(request: RemovalRequest): Promise<RemovalOutput> {
  const { id, source, adjustment, region } = request;
  if (!validRemoval(source, region)) throw new RangeError("Invalid removal area");
  const input = photoPixels(source, adjustment);
  const inputSha256 = await digestPixels(input);
  const patch = fillMarkedArea(input, region);
  overlay(input, region, patch);
  return { id, inputSha256, outputSha256: await digestPixels(input), patch };
}
