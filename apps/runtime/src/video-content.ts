import type { VideoMimeType } from "@clarkcant/contracts";

import { vint } from "./audio-content.ts";

/**
 * Whether bytes are a video this node keeps, read from the container's own headers.
 *
 * An MP4 or a WebM that holds a picture track. A sound recording in either container is not a video, so it is not kept
 * as one; a QuickTime movie is refused because not every page can play it. Nothing is decoded, so whether a file's codecs
 * play depends on the browser.
 */
export function sniffVideo(bytes: Uint8Array): VideoMimeType | undefined {
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return webmHoldsPicture(bytes) ? "video/webm" : undefined;
  }
  return ascii(bytes, 4, 4) === "ftyp" && ascii(bytes, 8, 4) !== "qt  " && mp4HoldsPicture(bytes) ? "video/mp4" : undefined;
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  let out = "";
  for (let index = at; index < at + length && index < bytes.byteLength; index += 1) out += String.fromCharCode(bytes[index] ?? 0);
  return out;
}

interface Part {
  id: number | string;
  body: number;
  end: number;
}

/** The boxes of an MP4 between two offsets. A size that does not fit ends the walk. */
function* boxes(bytes: Uint8Array, start: number, end: number): Generator<Part> {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = start;
  while (at + 8 <= end) {
    let size = data.getUint32(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > end) return;
      size = Number(data.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) size = end - at;
    if (size < header || at + size > end) return;
    yield { id: ascii(bytes, at + 4, 4), body: at + header, end: at + size };
    at += size;
  }
}

/** A track whose handler says it is a picture: `moov` › `trak` › `mdia` › `hdlr`. */
function mp4HoldsPicture(bytes: Uint8Array): boolean {
  const path = ["moov", "trak", "mdia", "hdlr"];
  const search = (start: number, end: number, depth: number): boolean => {
    for (const box of boxes(bytes, start, end)) {
      if (box.id !== path[depth]) continue;
      // A handler box is a version, flags and a reserved word, then what kind of track it handles.
      if (depth === path.length - 1) {
        if (ascii(bytes, box.body + 8, 4) === "vide") return true;
      } else if (search(box.body, box.end, depth + 1)) return true;
    }
    return false;
  };
  return search(0, bytes.byteLength, 0);
}

/** The elements of a WebM between two offsets. An element of unknown size runs to the end of its parent. */
function* elements(bytes: Uint8Array, start: number, end: number): Generator<Part> {
  let at = start;
  while (at < end) {
    const id = vint(bytes, at, true);
    if (id === undefined) return;
    const size = vint(bytes, at + id.length, false);
    if (size === undefined) return;
    const body = at + id.length + size.length;
    const next = size.unknown ? end : Math.min(end, body + size.value);
    yield { id: id.value, body, end: next };
    at = next;
  }
}

const EBML_HEADER = 0x1a45dfa3;
const DOC_TYPE = 0x4282;
const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const PICTURE_TRACK = 1;

function webmHoldsPicture(bytes: Uint8Array): boolean {
  let webm = false;
  for (const top of elements(bytes, 0, bytes.byteLength)) {
    if (top.id === EBML_HEADER) {
      // The same container family holds Matroska files, which not every page plays.
      for (const field of elements(bytes, top.body, top.end)) {
        if (field.id === DOC_TYPE) webm = ascii(bytes, field.body, field.end - field.body).replace(/\0+$/u, "") === "webm";
      }
    }
    if (top.id !== SEGMENT || !webm) continue;
    for (const child of elements(bytes, top.body, top.end)) {
      if (child.id !== TRACKS) continue;
      for (const entry of elements(bytes, child.body, child.end)) {
        if (entry.id !== TRACK_ENTRY) continue;
        for (const field of elements(bytes, entry.body, entry.end)) {
          if (field.id === TRACK_TYPE && bytes[field.body] === PICTURE_TRACK) return true;
        }
      }
    }
  }
  return false;
}
