import { createHash } from "node:crypto";

import { readmeGalleryLines, type Digest } from "@clarkcant/contracts";

import { managedGitBytes } from "./managed-git.ts";
import { readmePictureLinks } from "./readme-layout.ts";

/** A picture file of the repository a README shows, written as Markdown or in a centered block. */
const reference = /(?:!\[[^\][\\]*\]\(|\bsrc=["'])(?:\.\/)?((?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.png)(?=[)"'\s])/gi;

/**
 * Which of these images the committed README already shows, with the path of each.
 *
 * An image added earlier is recognized wherever the person has moved it and whatever they now call it or its file: the
 * committed file has to be the same bytes. A name proves nothing either way, so only files of the very same size are read.
 */
export async function readmeImagesPresent(
  repoPath: string, head: string, readme: string, images: readonly { sha256: Digest; sizeBytes: number }[], signal: AbortSignal,
  /** Which README this is. Left out for a request stored before that was, whose README.md is read as it was then. */
  file?: string,
): Promise<Map<Digest, string>> {
  const present = new Map<Digest, string>();
  const paths = new Set<string>();
  if (file !== undefined) {
    for (const { path } of readmePictureLinks(readme, file)) if (/\.png$/i.test(path)) paths.add(path);
  } else {
    const { lines, kinds } = readmeGalleryLines(readme);
    for (const [index, line] of lines.entries()) {
      // An example in a code block shows nobody the image.
      if (kinds[index] === "code" || /^(?: {4}|\t)/.test(line) || line.includes("`") || line.includes("<!--")) continue;
      for (const [, path] of line.matchAll(reference)) if (path) paths.add(path);
    }
  }
  if (!paths.size) return present;
  const listed = (await managedGitBytes(repoPath, ["ls-tree", "-l", "-z", head, "--", ...paths], signal)).toString();
  const files = new Map(listed.split("\0").flatMap((entry) => {
    const [, blob, size, path] = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+)$/.exec(entry) ?? [];
    return blob && path ? [[path, { blob, size: Number(size) }] as const] : [];
  }));
  // In the order of the README, so the same README always answers with the same place.
  for (const path of paths) {
    const file = files.get(path);
    if (!file || !images.some(({ sha256, sizeBytes }) => sizeBytes === file.size && !present.has(sha256))) continue;
    const bytes = await managedGitBytes(repoPath, ["cat-file", "blob", file.blob], signal);
    const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
    const image = images.find(({ sha256 }) => sha256 === digest);
    if (image && !present.has(image.sha256)) present.set(image.sha256, path);
  }
  return present;
}
