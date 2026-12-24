import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join, posix } from "node:path";

import type { Digest } from "@clarkcant/contracts";

import { managedGitBytes } from "./managed-git.ts";
import { readmePictureLinks } from "./readme-layout.ts";
import { pictureStems } from "./readme-words.ts";

/** Where one picture of a draft is in the repository. One that is `kept` was there before and is only shown. */
export interface PlacedPicture {
  digest: Digest;
  path: string;
  kept?: true | undefined;
}

/** Git leaves out every picture this project could hold, so none can become part of it. */
export class PicturesIgnored extends Error {}

const pictureFile = /\.(?:png|jpe?g|gif|webp|svg|avif)$/i;
/** A folder name that means the same on every system and in every address. */
const portable = /^(?:\.github\/|@?[\w-](?:[\w.-]*[\w-])?\/)*$/;
const codeFolder = /(?:^|\/)(?:src|lib|dist|build|out|test|tests|__tests__|fixtures|vendor|coverage)\//i;
const pictureFolder = /(?:^|\/)(?:assets|images?|imgs?|media|pictures|screenshots?|screens|gallery|shots)\/$/i;
/** A project's mark or a badge says where its brand is kept, and only sometimes where pictures go. */
const mark = /(?:^|[/_.-])(?:logo|logos|icon|icons|favicon|banner|badge|avatar|wordmark|brand)s?(?:[_.-]|$)/i;
const EXISTING = [
  "docs/screenshots/", "screenshots/", "docs/images/", "assets/screenshots/", "assets/images/", "assets/img/", "docs/assets/", "docs/img/",
  "assets/", "images/", "img/", "media/",
];
const GITHUB = ".github/assets/";

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
/** A README kept with the documents, perhaps as a translation, is about the folder around them and not a part of its own. */
const homeOf = (file: string) => folderOf(file).replace(/(?<=^|\/)(?:docs|\.github)\/(?:[a-z]{2}(?:-[a-z]{2,4})?\/)?$/i, "");
/** A picture of the repository a README can be given a link to. Others get a copy under a name that works everywhere. */
const linkable = /^(?:\.github\/)?(?:@?[\w-][\w.-]*\/)*[\w-][\w.-]*\.png$/;

function mostUsed(paths: readonly string[]): string[] {
  const folders = new Map<string, number>();
  for (const path of paths) folders.set(folderOf(path), (folders.get(folderOf(path)) ?? 0) + 1);
  return [...folders].sort((a, b) => b[1] - a[1]).map(([folder]) => folder);
}

/**
 * Folders for new pictures, the best first: what the README does already, then what the repository has, then
 * `.github/assets` when it is there, and `docs/images`. A package's own README looks in its own folder, also from the
 * package's `docs`.
 */
export function pictureFolders(readme: string, file: string, tracked: readonly string[]): string[] {
  const base = folderOf(file);
  const home = homeOf(file);
  const links = readmePictureLinks(readme, file).filter(({ path }) => pictureFile.test(path) && portable.test(folderOf(path)) && !codeFolder.test(folderOf(path)));
  const own = links.filter(({ path }) => !mark.test(path.slice(folderOf(path).length)));
  const under = new Map<string, { name: string; pictures: boolean }>();
  for (const path of tracked) {
    for (let folder = folderOf(path); folder; folder = folderOf(folder.slice(0, -1))) {
      const known = under.get(folder.toLowerCase());
      const direct = folder === folderOf(path) && pictureFile.test(path);
      if (known) known.pictures ||= direct;
      else under.set(folder.toLowerCase(), { name: folder, pictures: direct });
    }
  }
  const there = [...new Set([base, home])].flatMap((root) => EXISTING.flatMap((folder) => under.get((root + folder).toLowerCase()) ?? [])).filter(({ name }) => portable.test(name));
  return [...new Set([
    ...mostUsed(own.filter(({ gallery }) => gallery).map(({ path }) => path)),
    ...mostUsed(own.map(({ path }) => path)).filter((folder) => folder !== base),
    ...mostUsed(links.map(({ path }) => path)).filter((folder) => pictureFolder.test(folder)),
    ...there.filter(({ pictures }) => pictures).map(({ name }) => name),
    ...there.map(({ name }) => name),
    ...(home === "" && under.has(GITHUB) ? [under.get(GITHUB)!.name] : []),
    `${home}docs/images/`,
  ])];
}

const digestOf = (bytes: Buffer) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

/** Which of the pictures the repository holds already under these folders, whatever the file is called there. */
async function alreadyThere(
  root: string, head: string, folders: readonly string[], pictures: readonly { sha256: Digest; sizeBytes: number }[], signal: AbortSignal,
) {
  const found = new Map<Digest, string>();
  const names = folders.filter(Boolean);
  if (!names.length) return found;
  const listed = (await managedGitBytes(root, ["ls-tree", "-l", "-z", head, "--", ...names], signal)).toString();
  for (const entry of listed.split("\0")) {
    const [, blob, size, path] = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t(.+\.png)$/.exec(entry) ?? [];
    if (!blob || !path || !portable.test(folderOf(path)) || !/^[\w-][\w.-]*$/.test(posix.basename(path)) ||
      !pictures.some(({ sha256, sizeBytes }) => sizeBytes === Number(size) && !found.has(sha256))) continue;
    const digest = digestOf(await managedGitBytes(root, ["cat-file", "blob", blob], signal));
    const picture = pictures.find(({ sha256 }) => sha256 === digest);
    if (picture && !found.has(picture.sha256)) found.set(picture.sha256, path);
  }
  return found;
}

async function ignored(root: string, paths: readonly string[], signal: AbortSignal) {
  try {
    await managedGitBytes(root, ["check-ignore", "--", ...paths], signal);
    return true;
  } catch (cause) {
    if (cause instanceof Error && "code" in cause && cause.code === 1) return false;
    throw cause;
  }
}

/**
 * Choose a file for every picture once, when the person asks. The draft, its review and its Undo then use the same ones,
 * whatever the repository looks like by then. No file that is tracked, named in a README or on the disk is taken.
 */
export async function placePictures(
  root: string, head: string, readmes: readonly { file: string; text: string }[],
  pictures: readonly { filename: string; sha256: Digest; sizeBytes: number }[], shown: ReadonlyMap<Digest, string>, signal: AbortSignal,
): Promise<PlacedPicture[]> {
  const main = readmes[0];
  if (!main || !pictures.length) throw new Error("Choose a README and a picture.");
  const base = folderOf(main.file);
  const used = [...new Set(readmes.flatMap(({ file, text }) => readmePictureLinks(text, file).map(({ path }) => folderOf(path))))].filter((folder) => portable.test(folder));
  const roots = [...new Set([...[base, homeOf(main.file)].flatMap((root) => EXISTING.map((folder) => root + folder.split("/")[0]!)), GITHUB.slice(0, -1), ...used.filter(Boolean).map((folder) => folder.slice(0, -1))])];
  const tracked = (await managedGitBytes(root, ["ls-files", "-z", "--", ...roots.map((name) => `:(icase)${name}`)], signal)).toString().split("\0").filter(Boolean);
  const folders = pictureFolders(main.text, main.file, tracked);
  const there = new Map([...await alreadyThere(root, head, folders, pictures, signal), ...[...shown].filter(([, path]) => linkable.test(path))]);
  const fresh = pictures.filter(({ sha256 }) => !there.has(sha256));
  const names = pictureStems(fresh.map(({ filename }) => filename));
  const words = readmes.map(({ text }) => text.toLowerCase()).join("\n");
  const taken = new Set(tracked.map((path) => path.toLowerCase()));
  for (const folder of folders) {
    const chosen = new Map<Digest, string>();
    const mine = new Set<string>();
    for (const [index, { sha256 }] of fresh.entries()) {
      for (let count = 1; ; count++) {
        const name = `${names[index]!}${count === 1 ? "" : `-${String(count)}`}.png`;
        const path = folder + name;
        const key = path.toLowerCase();
        if (mine.has(key) || taken.has(key) || words.includes(key.slice(key.startsWith(base.toLowerCase()) ? base.length : 0)) || existsSync(join(root, path))) continue;
        mine.add(key);
        chosen.set(sha256, path);
        break;
      }
    }
    if (chosen.size && await ignored(root, [...chosen.values()], signal)) continue;
    return pictures.map(({ sha256 }) => {
      const kept = there.get(sha256);
      return kept === undefined ? { digest: sha256, path: chosen.get(sha256)! } : { digest: sha256, path: kept, kept: true as const };
    });
  }
  throw new PicturesIgnored("Git ignores pictures in every folder for them.");
}
