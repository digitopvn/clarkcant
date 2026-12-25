import { posix } from "node:path";

import { readmeGalleryLines } from "@clarkcant/contracts";

type Shot = { path: string; alt: string };

function galleryImages(shots: readonly Shot[], eol: string): string {
  if (!shots.length) throw new Error("The gallery needs an image.");
  return shots.map(({ path, alt }) => {
    if (!/^[a-zA-Z0-9_./-]+\.(?:png|webp)$/i.test(path)
      || path.split("/").some((part) => !part || part.startsWith(".") || part.endsWith("."))) {
      throw new Error("Invalid gallery image path.");
    }
    if (!alt.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>[\]\\]/u.test(alt)) throw new Error("Invalid gallery image description.");
    // Keep each image in its own paragraph so it can use the full width on narrow screens.
    return `![${alt.replace(/[*_`~&|]/g, (char) => `&#${char.charCodeAt(0)};`)}](${path})`;
  }).join(eol + eol);
}

const title = (text: string): string => text.trim().replace(/[ \t]+/g, " ").normalize().toLowerCase();

/**
 * A picture Clark placed of one page of a project's website, or of its dashboard: its own file name ends in part of the
 * picture's digest. A newer picture of the same page takes that line. A line a person wrote or reworded stays.
 */
const PAGE_PICTURE = /(?:^|\/)(website-(?:homepage|guide|pricing)|dashboard)-[0-9a-f]{12}\.png$/;

function earlierPictureOf({ path, alt }: Shot): RegExp | undefined {
  const page = PAGE_PICTURE.exec(path)?.[1];
  if (page === undefined || alt !== page.replace("-", " ")) return;
  return new RegExp(`^!\\[${alt}\\]\\((?:[\\w.-]+/)*${page}-[0-9a-f]{12}\\.png\\)$`);
}

/**
 * New pictures are inserted, and one that shows a page again takes the place of the earlier picture of it. Existing
 * prose, tables and user-edited descriptions are never regenerated, and no file is removed.
 */
export function composeGalleryMarkdown(readme: string, heading: string, shots: readonly Shot[]): string {
  const eol = readme.match(/\r?\n/)?.[0] ?? "\n";
  galleryImages(shots, eol);
  const paths = new Set(shots.map(({ path }) => path.toLowerCase()));
  if (paths.size !== shots.length) throw new Error("Duplicate gallery image path.");
  const { bom, lines, kinds } = readmeGalleryLines(readme);
  const target = title(heading);
  let firstSection = lines.length;
  let gallery: number | undefined;
  let inGallery = false;
  let overlaps = 0;
  const found = new Set<string>();
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r?\n$/, "");
    const image = /^!\[[^\][\\]+\]\(([\w./-]+)\)$/.exec(line)?.[1];
    // A filename in an image description is not a second reference to that image.
    for (const token of (image ?? line).toLowerCase().split(/[^\w./-]+/)) {
      if (/\.(?:png|webp)$/.test(token) && paths.has(posix.normalize(token))) overlaps++;
    }
    if (kinds[index] !== "markdown") continue;
    const section = /^ {0,3}(#{1,2})(?:[ \t]+(.*))?$/.exec(line);
    if (section) {
      const secondLevel = section[1] === "##";
      if (secondLevel) firstSection = Math.min(firstSection, index);
      inGallery = secondLevel && title((section[2] ?? "").trimEnd().replace(/(?<=[ \t])#+$/, "")) === target;
      if (inGallery) {
        if (gallery !== undefined) throw new Error("Multiple matching README sections.");
        gallery = index + 1;
      }
    }
    if (title(line) === target && /^ {0,3}-+$/.test(lines[index + 1]?.trimEnd() ?? "")) {
      throw new Error("Ambiguous underlined README heading.");
    }
    if (inGallery && image) found.add(image);
  }

  // A partial match, another use, or even a reference inside an example needs review.
  if (overlaps) {
    if (overlaps === shots.length && shots.every(({ path }) => found.has(path))) return readme;
    throw new Error("A gallery image path is already in use.");
  }

  const added = shots.filter((shot) => {
    const earlier = earlierPictureOf(shot);
    const index = earlier ? lines.findIndex((raw, at) => kinds[at] === "markdown" && earlier.test(raw.replace(/\r?\n$/, ""))) : -1;
    if (index < 0) return true;
    lines[index] = galleryImages([shot], eol) + (/\r?\n$/.exec(lines[index]!)?.[0] ?? "");
    return false;
  });
  if (!added.length) return bom + lines.join("");
  const images = galleryImages(added, eol);

  // A section the README already has may be called anything. One added here is a plain title.
  if (gallery === undefined && (heading !== heading.trim() || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,'’!?()/:+-]*$/u.test(heading))) {
    throw new Error("Invalid gallery heading.");
  }
  const at = gallery ?? firstSection;
  const before = lines.slice(0, at).join("");
  const after = lines.slice(at).join("");
  const block = gallery === undefined ? `## ${heading}${eol}${eol}${images}` : images;
  const gap = eol + eol;
  const prefix = !before || /\n\r?\n$/.test(before) ? "" : before.endsWith("\n") ? eol : gap;
  const suffix = !after ? (readme.endsWith("\n") ? eol : "") : /^\r?\n/.test(after) ? eol : gap;
  return bom + before + prefix + block + suffix + after;
}
