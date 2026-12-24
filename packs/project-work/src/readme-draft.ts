import { posix } from "node:path";

import type { Digest } from "@clarkcant/contracts";

import type { GalleryImage } from "./readme-gallery.ts";
import { insertPictures, pictureLines, type ReadmeShot } from "./readme-layout.ts";
import type { PlacedPicture } from "./readme-pictures.ts";
import { planReadmeImages } from "./readme-placement.ts";
import { describePictures, readmeLanguage, takenPage } from "./readme-words.ts";

/** One README of a draft as it is before the change, with the pictures of this request it shows already. */
export interface DraftReadme {
  file: string;
  before: string;
  present?: readonly Digest[] | undefined;
  beside?: string | undefined;
}

export interface DraftSource {
  filename: string;
  digest: Digest;
  bytes: Uint8Array;
}

/** A picture in one README: the file, what the README writes to show it and how it describes it. */
export interface DraftShot extends Omit<GalleryImage, "bytes"> {
  link: string;
  line: string;
  bytes: Uint8Array;
}

export interface DraftDocument {
  file: string;
  after: string;
  shots: DraftShot[];
  /** The same change to the same README with other line endings, as a checkout on another system has it. */
  compose: (before: string) => string;
}

export interface ReadmeDraftPlan {
  documents: DraftDocument[];
  /** Only the files the draft adds. */
  images: GalleryImage[];
  /** Set for a request made before the place of each picture was stored. Its draft is recognized by the first rules. */
  heading?: string;
}

function sizeOf(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 24) throw new Error("Choose a whole PNG.");
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/**
 * The whole change of a draft, worked out from stored facts and the original READMEs alone. The draft, its review, its
 * preview and its Undo all call this and have to get the same answer, so a request without `pictures` keeps the rules it
 * was made with.
 */
export function planReadmeDraft(
  readmes: readonly DraftReadme[], sources: readonly DraftSource[], pictures?: readonly PlacedPicture[],
  /** Only for a request without `pictures`: the gallery names known when the first drafts were made. */
  earlier = false,
): ReadmeDraftPlan {
  const [first] = readmes;
  if (!first) throw new Error("Choose a README.");
  const wanted = (readme: DraftReadme) => sources.filter(({ digest }) => !readme.present?.includes(digest));
  if (!pictures) {
    if (readmes.length > 1 || first.file !== "README.md") throw new Error("The request names no places.");
    const plan = planReadmeImages(first.before, wanted(first), first.beside, earlier);
    return {
      heading: plan.heading, images: plan.images,
      documents: [{
        file: first.file, after: plan.after, compose: (before) => planReadmeImages(before, wanted(first), first.beside, earlier).after,
        shots: plan.images.map((image) => ({ ...image, link: image.path, line: `![${image.alt}](${image.path})` })),
      }],
    };
  }
  if (new Set(sources.map(({ digest }) => digest)).size !== sources.length) throw new Error("Choose distinct images.");
  const placed = new Map(pictures.map((picture) => [picture.digest, picture]));
  const images: GalleryImage[] = [];
  const documents = readmes.map((readme): DraftDocument => {
    const added = wanted(readme);
    const language = readmeLanguage(readme.before, readme.file);
    const alts = describePictures(added.map(({ filename }) => filename), language);
    const shots = added.map(({ filename, digest, bytes }, index) => {
      const picture = placed.get(digest);
      if (!picture) throw new Error("A picture has no place.");
      const link = posix.relative(posix.dirname(readme.file), picture.path);
      const shot: ReadmeShot = { link, alt: alts[index]!, taken: takenPage(filename), ...sizeOf(bytes) };
      if (!picture.kept && !images.some((image) => image.digest === digest)) images.push({ path: picture.path, alt: shot.alt, digest, bytes });
      return { path: picture.path, digest, bytes, ...shot };
    });
    const lines = pictureLines(shots).flat();
    const compose = (before: string) => insertPictures(before, readme.file, language, shots, readme.beside);
    return {
      file: readme.file, compose, after: compose(readme.before),
      shots: shots.map(({ path, alt, digest, bytes, link }, index) => ({ path, alt, digest, bytes, link, line: lines[index]! })),
    };
  });
  return { documents, images };
}
