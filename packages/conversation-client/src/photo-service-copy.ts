import { useEffect, useState } from "react";

import type { ImageRegion } from "@clarkcant/contracts";

import { encodePhotoPng } from "./local-photo-png.ts";
import type { PhotoRevision } from "./local-photo-removal.ts";
import { photoPixels, type LocalPhoto } from "./local-photo.ts";

/**
 * What an image service would be handed for one edit, made before the person is asked: the PNG itself, so the size they
 * read is the size of the very bytes that a press sends, and nothing is made again after they agreed.
 */
export interface PhotoCopy {
  edit: PhotoRevision;
  /** What of the version it holds, in the original's pixels. */
  part: ImageRegion;
  png: Uint8Array<ArrayBuffer>;
}

export const wholeOf = ({ width, height }: { width: number; height: number }): ImageRegion => ({ x: 0, y: 0, width, height });

/**
 * What of a version a service gets: what the version shows, or as much of that around the marked area as the service
 * takes. A service draws better with more around the mark, so a part is as large as it may be. Nothing when even the mark
 * is too much for it.
 */
export function partToSend(view: ImageRegion, mark: ImageRegion, maxPixels: number): ImageRegion | undefined {
  if (view.width * view.height <= maxPixels) return view;
  const square = Math.floor(Math.sqrt(maxPixels));
  let height = Math.min(view.height, Math.floor(maxPixels / Math.min(view.width, Math.max(mark.width, square))));
  height = Math.max(height, mark.height);
  // A side that ends at the edge of the picture leaves room for the other one.
  const width = Math.min(view.width, Math.floor(maxPixels / height));
  if (width < mark.width || width * height <= mark.width * mark.height) return undefined;
  const start = (from: number, length: number, size: number, at: number, extent: number): number =>
    Math.max(from, Math.min(from + length - size, Math.round(at + (extent - size) / 2)));
  return {
    x: start(view.x, view.width, width, mark.x, mark.width), y: start(view.y, view.height, height, mark.y, mark.height), width, height,
  };
}

export async function preparePhotoCopy(photo: LocalPhoto, edit: PhotoRevision, part: ImageRegion): Promise<PhotoCopy> {
  const png = await encodePhotoPng(photoPixels(photo.source, edit, false, part));
  return { edit, part, png: new Uint8Array(await png.arrayBuffer()) };
}

/** The copy of what would be sent now. Nothing while it is being made, which starts again whenever the picture or the part changes. */
export function usePhotoCopy(photo: LocalPhoto, edit: PhotoRevision, part: ImageRegion | undefined): { copy?: PhotoCopy; failed?: true } {
  const [made, setMade] = useState<{ of: string; copy?: PhotoCopy; failed?: true }>();
  const of = part && [edit.id, part.x, part.y, part.width, part.height].join(" ");
  useEffect(() => {
    if (!part || of === undefined) return;
    let live = true;
    const keep = (outcome: { copy: PhotoCopy } | { failed: true }) => { if (live) setMade({ of, ...outcome }); };
    // A slider or a corner that is still being moved is not copied at every step.
    const timer = window.setTimeout(() => {
      preparePhotoCopy(photo, edit, part).then((copy) => keep({ copy }), () => keep({ failed: true }));
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [photo, of]);
  return made && made.of === of ? made : {};
}
