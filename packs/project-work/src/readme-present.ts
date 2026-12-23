import { createHash } from "node:crypto";

import { readmeGalleryLines, type Digest } from "@clarkcant/contracts";

import { managedGitBytes } from "./managed-git.ts";

/** An image file named by a gallery edit ends with the first twelve digits of its own digest. */
const reference = /!\[[^\][\\]*\]\((?:\.\/)?((?:[\w-][\w.-]*\/)*[\w-][\w.-]*-([0-9a-f]{12})\.png)\)/g;

/**
 * Which of these images the committed README already shows, with the path of each.
 *
 * A gallery path carries the start of the image's digest, so an image added earlier is recognized wherever the person
 * has moved it and whatever they now call it. The name alone proves nothing: the committed file has to be the same bytes.
 */
export async function readmeImagesPresent(
  repoPath: string, head: string, readme: string, digests: readonly Digest[], signal: AbortSignal,
): Promise<Map<Digest, string>> {
  const wanted = new Map(digests.map((digest) => [digest.replace("sha256:", "").slice(0, 12), digest]));
  const present = new Map<Digest, string>();
  const { lines, kinds } = readmeGalleryLines(readme);
  for (const [index, line] of lines.entries()) {
    // An example in a code block shows nobody the image.
    if (kinds[index] !== "markdown" || /^(?: {4}|\t)/.test(line) || line.includes("`") || line.includes("<!--")) continue;
    for (const [, path, id] of line.matchAll(reference)) {
      const digest = wanted.get(id!);
      if (!digest || !path || present.has(digest)) continue;
      const entry = (await managedGitBytes(repoPath, ["ls-tree", "-z", head, "--", path], signal)).toString();
      const blob = /^100(?:644|755) blob ([0-9a-f]+)\t/.exec(entry)?.[1];
      if (!blob) continue;
      const bytes = await managedGitBytes(repoPath, ["cat-file", "blob", blob], signal);
      if (`sha256:${createHash("sha256").update(bytes).digest("hex")}` === digest) present.set(digest, path);
    }
  }
  return present;
}
