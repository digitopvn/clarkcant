import { posix } from "node:path";

import { readmeFileSchema } from "@clarkcant/contracts";

import { managedGitBytes } from "./managed-git.ts";
import type { ReadmeLanguage } from "./readme-words.ts";

/** What a person said about which README they mean, beside the project. */
export interface ReadmeWish {
  /** The name of a part of the project as they said it, in the order to try: "web", "packages/web". */
  parts?: readonly string[];
  /** One language, or a README and its translation. */
  language?: ReadmeLanguage | "both";
}

/** `other` is the translation that stays as it is. `alone` says that both were asked for and only one is there. */
export type ReadmeFiles = { kind: "files"; files: string[]; other?: string; alone?: true };

export type ReadmeChoice =
  | ReadmeFiles
  /** The same words fit more than one. Each is named by a folder or a file, as the person can say it back. */
  | { kind: "ask"; options: { name: string; choice: ReadmeFiles }[] }
  | { kind: "none"; what: "part" | "language" | "readme"; have: string[] };

/** Code of others, and READMEs that are data of a test, are nobody's README. */
const foreign = /(?:^|\/)(?:node_modules|vendor|third[_-]party|fixtures?|__fixtures__|testdata|templates?)\//i;

/** The READMEs Git tracks here. One whose name another system cannot hold is left out. */
export async function listReadmes(root: string, signal: AbortSignal): Promise<string[]> {
  const listed = await managedGitBytes(root, ["ls-files", "-z", "--", ":(icase,glob)**/readme*.md"], signal);
  return [...new Set(listed.toString().split("\0"))].filter((file) => readmeFileSchema.safeParse(file).success && !foreign.test(file));
}

const folderOf = (file: string) => file.includes("/") ? posix.dirname(file) : "";
const same = (text: string) => text.normalize("NFC").toLowerCase().replace(/[\s_-]+/g, "-");

/** The language a file name or its folder says, such as `README.vi.md`, `README_vi-VN.md` and `docs/vi/README.md`. */
function named(file: string): string | undefined {
  const suffix = /^readme[._-]([a-z]{2})(?:[-_][a-z]{2,4})?\.md$/i.exec(posix.basename(file))?.[1] ??
    /(?:^|\/)([a-z]{2})(?:-[a-z]{2,4})?\/readme\.md$/i.exec(file)?.[1];
  return suffix?.toLowerCase();
}

const isMain = (file: string) => /^readme\.md$/i.test(posix.basename(file));
const isLanguage = (code: string | undefined): boolean => code === "vi" || code === "en";

const askFor = (files: readonly string[]): ReadmeChoice => ({ kind: "ask", options: files.map((file) => ({ name: file, choice: { kind: "files", files: [file] } })) });

/**
 * Which files the person means. `languageOf` reads a README's own prose, and only the ones that could be the answer are
 * read. Nothing is guessed: words that fit two files are a question, and words that fit none say so.
 */
export async function chooseReadmes(
  files: readonly string[], wish: ReadmeWish, languageOf: (file: string) => Promise<ReadmeLanguage>,
): Promise<ReadmeChoice> {
  let folder = "";
  if (wish.parts) {
    const folders = [...new Set(files.map(folderOf))].filter((name) => name && name !== ".github" && !isLanguage(named(`${name}/README.md`)));
    const found = wish.parts.map((part) => {
      const wanted = same(part.replace(/^\.?\/+|\/+$/g, ""));
      const exact = folders.filter((name) => same(name) === wanted);
      return exact.length ? exact : folders.filter((name) => same(name).endsWith(`/${wanted}`));
    }).find((matches) => matches.length);
    if (!found) return { kind: "none", what: "part", have: folders.filter((name) => !name.split("/").slice(0, -1).some((_, index, all) => folders.includes(all.slice(0, index + 1).join("/")))).sort() };
    if (found.length > 1) {
      // Only the ones that have what was asked for are worth a question. The Vietnamese README of "web" may be just one.
      const choices = await Promise.all([...found].sort().map(async (name) => ({ name, choice: await chooseReadmes(files, { ...wish, parts: [name] }, languageOf) })));
      const options = choices.flatMap(({ name, choice }) => choice.kind === "files" ? [{ name, choice }] : choice.kind === "ask" ? choice.options : []);
      return options.length > 1 ? { kind: "ask", options } : options[0]?.choice ?? choices[0]!.choice;
    }
    folder = found[0]!;
  }
  const mains = files.filter((file) => isMain(file) && folderOf(file) === folder);
  // GitHub shows the one in `.github` or `docs` for a repository that has none in its first folder.
  const main = mains[0] ?? (folder ? undefined : [".github", "docs"].flatMap((name) => files.filter((file) => isMain(file) && folderOf(file) === name))[0]);
  const translations = (language: ReadmeLanguage) => {
    const all = files.filter((file) => named(file) === language && file !== main && (!folder || file.startsWith(`${folder}/`)) &&
      // The translation of another part of the project is not this one's.
      !files.some((other) => isMain(other) && !named(other) && folderOf(other) !== folder && folderOf(other) !== "docs" && folderOf(file).startsWith(folderOf(other) || "/")));
    const near = all.filter((file) => folderOf(file) === folder);
    return near.length ? near : all;
  };
  const vi = translations("vi");
  const en = translations("en");
  if (!wish.language) {
    const [other] = vi.length ? vi : en;
    if (main) return { kind: "files", files: [main], ...(other ? { other } : {}) };
    const left = [...vi, ...en];
    return left.length === 1 ? { kind: "files", files: left } : left.length ? askFor(left) : { kind: "none", what: "readme", have: [] };
  }
  if (wish.language === "both") {
    const first = main ?? en[0];
    const rest = first === undefined ? vi : vi.length ? vi : en.filter((file) => file !== first);
    if (rest.length > 1) return { kind: "ask", options: rest.map((file) => ({ name: file, choice: { kind: "files", files: first ? [first, file] : [file] } })) };
    const both = [first, rest[0]].filter((file) => file !== undefined);
    return both.length ? { kind: "files", files: both, ...(both.length === 1 ? { alone: true } : {}) } : { kind: "none", what: "readme", have: [] };
  }
  const own = wish.language === "vi" ? vi : en;
  if (own.length > 1) return askFor(own);
  if (own.length) return { kind: "files", files: own };
  if (main && await languageOf(main) === wish.language) return { kind: "files", files: [main] };
  return { kind: "none", what: "language", have: main ? [main] : [] };
}
