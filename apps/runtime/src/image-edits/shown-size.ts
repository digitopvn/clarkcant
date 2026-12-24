import { fitPhoto } from "@clarkcant/contracts";

import { detectImageFormat, type ImageFormat } from "../blobs.ts";

/**
 * How large a picture is once a browser shows it.
 *
 * A camera writes a photo the way its sensor lies and notes which way is up. A browser turns it, so a copy made from what
 * it shows can be as wide as the file says it is high. The note is read here from the file's own bytes, and nothing else
 * in them is: a picture without one, or with one that cannot be read, is not turned.
 */

const ascii = (bytes: Uint8Array, from: number, length: number): string => String.fromCharCode(...bytes.subarray(from, from + length));

/** The orientation in a block of Exif data, 1 to 8, as its first directory gives it. */
function orientationIn(exif: Uint8Array): number | undefined {
  // In a JPEG, and in some WebP files, the block starts with its own name.
  const block = ascii(exif, 0, 6) === "Exif\0\0" ? exif.subarray(6) : exif;
  if (block.byteLength < 8) return undefined;
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  const order = ascii(block, 0, 2);
  if (order !== "II" && order !== "MM") return undefined;
  const little = order === "II";
  const directory = view.getUint32(4, little);
  if (directory + 2 > block.byteLength) return undefined;
  const entries = view.getUint16(directory, little);
  for (let entry = 0; entry < entries; entry++) {
    const at = directory + 2 + entry * 12;
    if (at + 12 > block.byteLength) return undefined;
    if (view.getUint16(at, little) === 0x0112) return view.getUint16(at + 8, little);
  }
  return undefined;
}

/** The block of Exif data in a picture's file, where its kind keeps one. */
function exifOf(bytes: Uint8Array, { mimeType }: ImageFormat): Uint8Array | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (mimeType === "image/jpeg") {
    for (let at = 2; at + 4 <= bytes.byteLength && bytes[at] === 0xff;) {
      const marker = bytes[at + 1]!;
      const length = view.getUint16(at + 2);
      // The picture itself starts here, and what describes it comes before.
      if (marker === 0xda || length < 2) return undefined;
      if (marker === 0xe1 && ascii(bytes, at + 4, 6) === "Exif\0\0") return bytes.subarray(at + 4, at + 2 + length);
      at += 2 + length;
    }
    return undefined;
  }
  const webp = mimeType === "image/webp";
  if (!webp && mimeType !== "image/png") return undefined;
  for (let at = webp ? 12 : 8; at + 12 <= bytes.byteLength;) {
    const length = webp ? view.getUint32(at + 4, true) : view.getUint32(at);
    const name = ascii(bytes, webp ? at : at + 4, 4);
    if (name === (webp ? "EXIF" : "eXIf")) return bytes.subarray(at + 8, at + 8 + length);
    at += webp ? 8 + length + (length % 2) : 12 + length;
  }
  return undefined;
}

export interface Size { width: number; height: number }

/**
 * The sizes a whole copy of this picture can have. One, unless the file says it lies on its side: then the size the other
 * way around as well, because not every browser turns every kind of file.
 */
export function shownSizes(bytes: Uint8Array): Size[] {
  const format = detectImageFormat(bytes);
  if (!format?.width || !format.height) return [];
  const { width, height } = format;
  const exif = exifOf(bytes, format);
  const orientation = exif ? orientationIn(exif) ?? 1 : 1;
  return [fitPhoto(width, height), ...(orientation >= 5 && orientation <= 8 ? [fitPhoto(height, width)] : [])];
}
