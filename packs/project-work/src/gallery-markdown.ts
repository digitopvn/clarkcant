import { posix } from "node:path";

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

/** Insert only. Existing prose, tables and user-edited descriptions are never regenerated. */
export function composeGalleryMarkdown(readme: string, heading: string, shots: readonly Shot[]): string {
  if (heading !== heading.trim() || !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,'’!?()/:+-]*$/u.test(heading)) {
    throw new Error("Invalid gallery heading.");
  }
  if (readme.includes("\0") || /\r(?!\n)/.test(readme)) throw new Error("Unsupported README text.");
  const eol = readme.match(/\r?\n/)?.[0] ?? "\n";
  const images = galleryImages(shots, eol);
  const paths = new Set(shots.map(({ path }) => path.toLowerCase()));
  if (paths.size !== shots.length) throw new Error("Duplicate gallery image path.");
  const bom = readme.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = readme.slice(bom.length).split(/(?<=\n)/);
  const target = title(heading);
  let firstSection = lines.length;
  let gallery: number | undefined;
  let inGallery = false;
  let fence: string | undefined;
  let overlaps = 0;
  const found = new Set<string>();
  for (const [index, raw] of lines.entries()) {
    const line = raw.replace(/\r?\n$/, "");
    const image = /^!\[[^\][\\]+\]\(([\w./-]+)\)$/.exec(line)?.[1];
    // A filename in an image description is not a second reference to that image.
    for (const token of (image ?? line).toLowerCase().split(/[^\w./-]+/)) {
      if (/\.(?:png|webp)$/.test(token) && paths.has(posix.normalize(token))) overlaps++;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    // Limit placement to ordinary Markdown sections. Don't guess inside HTML or front matter.
    if (/^ {0,3}<(?!!--.*-->)/.test(line) || line.lastIndexOf("<!--") > line.lastIndexOf("-->")
      || (index === 0 && /^(?:---|\+\+\+)[ \t]*$/.test(line))) throw new Error("Unsupported README block.");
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
  if (fence) throw new Error("Unclosed README code fence.");

  // A partial match, another use, or even a reference inside an example needs review.
  if (overlaps) {
    if (overlaps === shots.length && shots.every(({ path }) => found.has(path))) return readme;
    throw new Error("A gallery image path is already in use.");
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
