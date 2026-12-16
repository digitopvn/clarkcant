import { digestSchema, looksLikePathOrUrl, type Digest } from "@clarkcant/contracts";

import { composeGalleryMarkdown } from "./gallery-markdown.ts";
import type { GalleryImage } from "./readme-gallery.ts";

// Only ordinary image paragraphs and table cells suggest a directory. Never adopt arbitrary repository paths.
const localImage = /^!\[[^\][\\]*\]\((?:\.\/)?((?:(?:assets|docs(?:-[\w-]+)?|gallery|images|img|media|public|screenshots|static)\/){0,4})[\w-][\w.-]*\.(?:png|webp|jpe?g|gif|svg)\)$/i;
const galleryTitle = /^(?:demo|gallery|screenshots?|ảnh chụp(?: màn hình)?|thư viện ảnh)$/iu;

function placement(before: string) {
  const folders = new Set<string>();
  const galleries: { heading: string; folders: Set<string> }[] = [];
  let section: Set<string> | undefined;
  let fence: string | undefined;
  for (const line of before.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const title = /^ {0,3}(#{1,2})(?:[ \t]+(.*))?$/.exec(line);
    if (title) {
      section = undefined;
      const heading = (title[2] ?? "").trim().replace(/[ \t]+/g, " ").replace(/ #+$/, "").normalize();
      if (title[1] === "##" && galleryTitle.test(heading)) {
        section = new Set<string>();
        galleries.push({ heading, folders: section });
      }
      continue;
    }
    if (/^(?: {4}|\t)/.test(line) || line.includes("`") || line.includes("<!--")) continue;
    for (const cell of line.split("|")) {
      const folder = localImage.exec(cell.trim())?.[1];
      if (folder === undefined) continue;
      folders.add(folder);
      section?.add(folder);
    }
  }
  const gallery = galleries.length === 1 ? galleries[0] : galleries.find(({ heading }) => /^screenshots$/i.test(heading));
  const choices = gallery?.folders.size ? gallery.folders : folders;
  return { heading: gallery?.heading ?? "Screenshots", folder: choices.size === 1 ? [...choices][0] : "" };
}

/** Suggest a draft from already verified PNGs. The host checks the actual checkout and authorizes each edit. */
export function planReadmeImages(
  before: string,
  sources: readonly { filename: string; digest: Digest; bytes: Uint8Array }[],
): { heading: string; images: GalleryImage[]; after: string } {
  if (new Set(sources.map((source) => source.digest)).size !== sources.length) throw new Error("Choose distinct images.");
  const { heading, folder } = placement(before);
  const images = sources.map(({ filename, digest, bytes }, index) => {
    const name = looksLikePathOrUrl(filename) ? "" : filename.replace(/\.png$/i, "").normalize();
    const label = name.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)?.join(" ") ?? "";
    const alt = label || `Screenshot ${index + 1}`;
    const stem = label.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replaceAll("đ", "d")
      .replace(/[^a-z0-9]+/g, "-").slice(0, 64).replace(/^-|-$/g, "") || "screenshot";
    const id = digestSchema.parse(digest).replace("sha256:", "").slice(0, 12);
    const path = `${folder}${stem}-${id}.png`;
    return { path, alt, digest, bytes };
  });
  return { heading, images, after: composeGalleryMarkdown(before, heading, images) };
}
