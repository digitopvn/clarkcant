import { posix } from "node:path";

import { digestSchema, looksLikePathOrUrl, readmeGalleryLines, type Digest } from "@clarkcant/contracts";

import { composeGalleryMarkdown } from "./gallery-markdown.ts";
import type { GalleryImage } from "./readme-gallery.ts";

// Only ordinary image paragraphs and table cells suggest a directory. Never adopt arbitrary repository paths.
const localImage = /^!\[[^\][\\]*\]\((?:\.\/)?((?:(?:assets|docs(?:-[\w-]+)?|gallery|images|img|media|public|screenshots|static)\/){0,4})[\w-][\w.-]*\.(?:png|webp|jpe?g|gif|svg)\)$/i;
const galleryTitle = /^(?:demo|gallery|previews?|screenshots?|screens|(?:hình )?ảnh|hình(?: chụp)?|ảnh (?:chụp|minh họa|minh hoạ)|(?:ảnh|hình) chụp màn hình|thư viện ảnh|xem trước)$/iu;
/** "📸 Screenshots" and "Screenshots:" are that section too. */
const bareTitle = (heading: string) => heading.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
/** The only names, written plainly, that drafts were placed by at first. Kept so that those can still be shown and undone. */
const earlierGalleryTitle = /^(?:demo|gallery|screenshots?|ảnh chụp(?: màn hình)?|thư viện ảnh)$/iu;

/**
 * Where new images go: the README's own gallery, else the section that holds `beside`, else a section of their own. A
 * section is found again by its name, so one that shares it with another is not such a place.
 */
function placement(before: string, beside?: string, earlier = false) {
  const names = earlier ? earlierGalleryTitle : galleryTitle;
  const nameOf = earlier ? (heading: string) => heading : bareTitle;
  const folders = new Set<string>();
  const galleries: { heading: string; folders: Set<string> }[] = [];
  let section: { heading: string; folders: Set<string> } | undefined;
  let holding: typeof section;
  const named: string[] = [];
  const { lines, kinds } = readmeGalleryLines(before);
  for (const [index, raw] of lines.entries()) {
    if (kinds[index] !== "markdown") continue;
    const line = raw.replace(/\r?\n$/, "");
    const title = /^ {0,3}(#{1,2})(?:[ \t]+(.*))?$/.exec(line);
    if (title) {
      section = undefined;
      const heading = (title[2] ?? "").trim().replace(/[ \t]+/g, " ").replace(/ #+$/, "").normalize();
      if (title[1] === "##" && heading) {
        section = { heading, folders: new Set<string>() };
        named.push(heading.toLowerCase());
        if (names.test(nameOf(heading))) galleries.push(section);
      }
      continue;
    }
    if (/^(?: {4}|\t)/.test(line) || line.includes("`") || line.includes("<!--")) continue;
    if (beside && line.split(/[^\w./-]+/).some((token) => posix.normalize(token) === beside)) holding ??= section;
    for (const cell of line.split("|")) {
      const folder = localImage.exec(cell.trim())?.[1];
      if (folder === undefined) continue;
      folders.add(folder);
      section?.folders.add(folder);
    }
  }
  if (named.filter((heading) => heading === holding?.heading.toLowerCase()).length > 1) holding = undefined;
  const gallery = (galleries.length === 1 ? galleries[0] : galleries.find(({ heading }) => /^screenshots$/i.test(nameOf(heading)))) ?? holding;
  const choices = gallery?.folders.size ? gallery.folders : folders;
  return { heading: gallery?.heading ?? "Screenshots", folder: choices.size === 1 ? [...choices][0] : "" };
}

/** Suggest a draft from already verified PNGs. The host checks the actual checkout and authorizes each edit. */
export function planReadmeImages(
  before: string,
  sources: readonly { filename: string; digest: Digest; bytes: Uint8Array }[],
  /** An image of the same request the README already shows. The new ones join its section, whatever that is called. */
  beside?: string,
  /** Work out where a draft went that was made before more gallery names were known. Never for a new draft. */
  earlier = false,
): { heading: string; images: GalleryImage[]; after: string } {
  if (new Set(sources.map((source) => source.digest)).size !== sources.length) throw new Error("Choose distinct images.");
  const { heading, folder } = placement(before, beside, earlier);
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
