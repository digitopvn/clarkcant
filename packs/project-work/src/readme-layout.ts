import { posix } from "node:path";

import { readmeGalleryLines } from "@clarkcant/contracts";

import { GALLERY_TITLE, type ReadmeLanguage } from "./readme-words.ts";

/** A picture as one README shows it. `link` is relative to that README's folder. */
export interface ReadmeShot {
  link: string;
  alt: string;
  width: number;
  height: number;
  /** Set for a picture Clark took of one page. A newer one takes the line of the earlier one. */
  taken?: string | undefined;
}

const galleryTitle = /^(?:demos?|gallery|previews?|screenshots?|screens|screen ?shots?|pictures|(?:hình )?ảnh|hình(?: (?:ảnh|chụp))?|(?:một số )?(?:hình )?ảnh (?:chụp|demo|minh họa|minh hoạ)|(?:ảnh|hình)(?: ảnh)? chụp màn hình|thư viện ảnh|xem trước)$/iu;
const demoTitle = /^demos?$/iu;
const previewTitle = /^(?:previews?|xem trước)$/iu;
const introTitle = /^(?:about(?: .*)?|introduction|intro|overview|description|summary|purpose|motivation|background|why(?: .*)?|what(?: (?:is|does|it does) ?.*)?|giới thiệu(?: .*)?|tổng quan|mô tả|mục đích|bối cảnh|vì sao(?: .*)?|tại sao(?: .*)?|(?:.* )?là gì)$/iu;
const contentsTitle = /^(?:table of contents|contents|toc|mục lục|nội dung)$/iu;
/** "📸 Screenshots" and "Screenshots:" are that section too. */
const bare = (title: string) => title.normalize("NFC").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
const isBlank = (line: string | undefined) => line === undefined || /^[ \t]*(?:\r?\n)?$/.test(line);
/** Only an anchor, which belongs to the heading under it. */
const anchor = /^ {0,3}<a\b[^<>]*>(?:[ \t]*<\/a>)?[ \t]*$/i;
/** A note right above a heading is about that heading, unless it closes something above. */
const noteAbove = /^ {0,3}<!--(?!.*\b(?:end|stop|restore|enable)\b)(?:(?!-->).)*-->[ \t]*$/i;
/** Written this way by the README's own pictures and by the ones added here. */
const pictures = /!\[[^\][]*\]\(\s*<?([^()<>\s]+)>?(?:\s+["'(][^\n]*?)?\)|<img\b[^<>]*?\bsrc=["']([^"'<>]+)["']/gi;

interface Heading { line: number; level: number; title: string; text: number }
interface Page {
  bom: string;
  lines: string[];
  kinds: readonly ("markdown" | "code" | "decoration")[];
  headings: Heading[];
}

function page(readme: string): Page {
  const { bom, lines, kinds } = readmeGalleryLines(readme);
  const headings: Heading[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").trimEnd();
    if (kinds[i] === "code") continue;
    if (kinds[i] === "decoration") {
      if (kinds[i - 1] === "decoration") continue;
      let end = i;
      while (end < lines.length && kinds[end] === "decoration") end++;
      // A title written in HTML, often with the logo and a sentence around it. One inside a table or a folded part is not.
      const block = lines.slice(i, end).join("").trim();
      const html = /^<(?:p|h[1-6]|div|img|a|picture|br)\b/i.test(block) ? /<h([1-6])\b[^<>]*>([\s\S]*?)<\/h\1>/i.exec(block) : null;
      if (html) headings.push({ line: i, level: Number(html[1]), title: html[2]!.replace(/<[^<>]*>/g, " ").replace(/\s+/g, " ").trim(), text: end });
      continue;
    }
    const hash = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line);
    if (hash) {
      headings.push({ line: i, level: hash[1]!.length, title: (hash[2] ?? "").replace(/(?:^|[ \t]+)#+$/, "").trim(), text: i + 1 });
      continue;
    }
    // An underlined title: the whole paragraph above the line. Under a list, a quote or a table the line is something else.
    if (!/^ {0,3}(?:=+|-+)$/.test(line) || isBlank(lines[i - 1]) || headings.at(-1)?.text === i) continue;
    let start = i;
    while (start > 0 && kinds[start - 1] === "markdown" && !isBlank(lines[start - 1]) && headings.at(-1)?.text !== start) start--;
    const above = lines.slice(start, i);
    if (!above.length || above.some((text) => /^ {0,3}(?:[-*+>|<]|\d+[.)]|#{1,6}(?:[ \t]|$))|^(?: {4}|\t)/.test(text))) continue;
    headings.push({ line: start, level: line.trim().startsWith("=") ? 1 : 2, title: above.join(" ").replace(/\s+/g, " ").trim(), text: i + 1 });
  }
  return { bom, lines, kinds, headings };
}

/** The picture files of the repository a line shows, with the folder of this README taken into account. */
function shownIn(line: string, folder: string): string[] {
  return [...line.replace(/`[^`]*`/g, "").matchAll(pictures)].flatMap((match) => {
    const link = (match[1] ?? match[2] ?? "").replace(/[?#].*$/, "");
    if (!link || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(link)) return [];
    const path = posix.normalize(link.startsWith("/") ? link.slice(1) : posix.join(folder, link));
    return path.startsWith("../") ? [] : [path];
  });
}

/** What a README shows and where. Pictures in an example are not shown. */
export function readmePictureLinks(readme: string, file: string): { path: string; gallery: boolean }[] {
  const { lines, kinds, headings } = page(readme);
  const gallery = galleryOf({ bom: "", lines, kinds, headings });
  const folder = posix.dirname(file);
  const end = gallery ? headings.find(({ line, level }) => line > gallery.line && level <= gallery.level)?.line ?? lines.length : 0;
  return lines.flatMap((line, i) => kinds[i] === "code" || /^(?: {4}|\t)/.test(line) && kinds[i] === "markdown" ? []
    : shownIn(line, folder).map((path) => ({ path, gallery: gallery !== undefined && i > gallery.line && i < end })));
}

/**
 * The README's own place for pictures. Of several, the one called so in plain words or the one that has pictures. A
 * "Demo" beside a "Preview" says that neither is that place, so the pictures get a section of their own.
 */
function galleryOf({ lines, kinds, headings }: Page): Heading | undefined {
  const all = headings.filter(({ title, level }, index) => level <= 3 && galleryTitle.test(bare(title)) && !(index === 0 && level === 1));
  if (all.length < 2) return all[0];
  const titles = all.map(({ title }) => bare(title.normalize("NFC")));
  const [demos, previews] = [titles.filter((title) => demoTitle.test(title)), titles.filter((title) => previewTitle.test(title))];
  if (demos.length && previews.length && demos.length + previews.length === all.length) return undefined;
  const holds = (heading: Heading) => {
    const next = headings.find(({ line }) => line > heading.line)?.line ?? lines.length;
    return lines.some((line, i) => i > heading.line && i < next && kinds[i] !== "code" && shownIn(line, ".").length > 0);
  };
  const plain = (heading: Heading) => /screenshot|chụp màn hình/iu.test(heading.title.normalize("NFC"));
  return all.find((heading) => plain(heading) && holds(heading)) ?? all.find(holds) ?? all.find(plain) ?? all[0];
}

/** The last line of what stands directly under a heading: before the next one, a line across the page or the end of a box. */
function contentEnd(sheet: Page, from: number) {
  const { lines, kinds, headings } = sheet;
  const heading = headings.find(({ line }) => line >= from);
  const next = heading ? aboveHeading(sheet, heading.line, from) : lines.length;
  let boxes = 0;
  let end = from;
  for (let i = from; i < next; i++) {
    const line = (lines[i] ?? "").trim();
    if (kinds[i] === "decoration" && /^<div\b[^<>]*>$/i.test(line) && isBlank(lines[i + 1])) boxes++;
    if (kinds[i] === "decoration" && /^<\/div>$/i.test(line) && isBlank(lines[i - 1]) && --boxes < 0) break;
    if (kinds[i] === "markdown" && !boxes && isBlank(lines[i - 1]) && /^(?:-[ \t]*){3,}$|^(?:\*[ \t]*){3,}$|^(?:_[ \t]*){3,}$/.test(line)) break;
    end = i + 1;
  }
  return end;
}

/** Above the notes and anchors that belong to the heading on this line. */
function aboveHeading({ lines, kinds }: Page, heading: number, floor: number) {
  let at = heading;
  for (let i = heading - 1; i >= floor; i--) {
    const line = (lines[i] ?? "").trimEnd();
    if (isBlank(line)) continue;
    if (kinds[i] === "code" || !(anchor.test(line) || (i === at - 1 && noteAbove.test(line)))) break;
    at = i;
  }
  return at;
}

const isProse = (line: string, kind: string) => kind === "markdown" && !isBlank(line) &&
  /\p{L}/u.test(line.replace(/<!--.*?-->|!?\[[^\][]*\]\([^()]*\)|\[!\[[^\][]*\]\([^()]*\)\]\([^()]*\)|<[^<>]*>/g, ""));

/**
 * Where the pictures go, as the number of the line they stand before.
 *
 * In this order: at the end of the README's own section for pictures; after the picture of the same request it already
 * shows; and else in a section of their own after the introduction, before the first section that is not one.
 */
function placeOf(sheet: Page, file: string, beside?: string): { at: number; heading?: number } {
  const { lines, kinds, headings } = sheet;
  const gallery = galleryOf(sheet);
  if (gallery) return { at: contentEnd(sheet, gallery.text) };
  const near = beside === undefined ? -1 : lines.findIndex((line, i) => kinds[i] !== "code" && shownIn(line, posix.dirname(file)).includes(beside));
  if (near >= 0) {
    let end = near + 1;
    while (end < lines.length && (kinds[near] === "decoration" ? kinds[end] === "decoration"
      : !isBlank(lines[end]) && !headings.some(({ line }) => line === end))) end++;
    return { at: end };
  }
  const prose = (from: number, to: number) => lines.slice(from, to).some((line, i) => isProse(line, kinds[from + i]!));
  const [first] = headings;
  const titled = first !== undefined && (first.level === 1 || !prose(0, first.line));
  const rest = titled ? headings.slice(1) : headings;
  let next = 0;
  if (!prose(titled ? first.text : 0, rest[0]?.line ?? lines.length)) {
    // Nothing is said before the first section, so an introduction with a title of its own comes first.
    let look = 0;
    while (rest[look] && contentsTitle.test(bare(rest[look]!.title))) look++;
    const intro = rest[look];
    if (intro && introTitle.test(bare(intro.title))) {
      next = rest.findIndex(({ level }, index) => index > look && level <= intro.level);
      if (next < 0) next = rest.length;
    }
  }
  const target = rest[next];
  if (!target) return { at: lines.length, heading: Math.max(2, rest[0]?.level ?? 2) };
  const floor = (rest[next - 1] ?? (titled ? first : undefined))?.text ?? 0;
  return { at: aboveHeading(sheet, target.line, floor), heading: Math.min(6, Math.max(2, target.level)) };
}

const tall = ({ width, height }: ReadmeShot) => height > width * 1.2;
/** A phone's picture at the size of a phone, and a long page wide enough to read. GitHub makes either fit a small screen. */
const shownWidth = ({ width, height }: ReadmeShot) => Math.min(width, Math.round(Math.min(480, Math.max(240, height > width * 3 ? 480 : 640 * width / height))));

/**
 * The lines that show the pictures. A wide one is plain Markdown over the full width; tall ones get a width, and those
 * next to each other stand side by side. Nothing here depends on a light or a dark page.
 */
export function pictureLines(shots: readonly ReadmeShot[]): string[][] {
  const blocks: string[][] = [];
  let row = false;
  for (const shot of shots) {
    if (!/^(?:\.\.\/)*(?:\.github\/|@?[\w-][\w.-]*\/)*[\w-][\w.-]*\.png$/.test(shot.link)) throw new Error("Invalid picture path.");
    if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} ]*$/u.test(shot.alt)) throw new Error("Invalid picture description.");
    const line = tall(shot) ? `<img src="${shot.link}" alt="${shot.alt}" width="${String(shownWidth(shot))}">` : `![${shot.alt}](${shot.link})`;
    if (row && tall(shot)) blocks.at(-1)!.push(line);
    else blocks.push([line]);
    row = tall(shot);
  }
  return blocks;
}

/**
 * The line Clark wrote for this page before: the description it gives the page with one of its file names, as they are
 * written today or as they were first. A line a person worded otherwise, or one in an example, is not found.
 */
function earlierLine({ lines, kinds }: Page, { taken, alt }: ReadmeShot): number {
  if (taken === undefined) return -1;
  const first = taken === "dashboard" ? "dashboard" : `website-${taken}`;
  const written = [[alt, `${taken}(?:-\\d{1,3})?`], [first.replace("-", " "), `${first}-[0-9a-f]{12}`]].flatMap(([text, name]) => {
    const link = `(?:[\\w.@-]+/)*${name!}\\.png`;
    return [`!\\[${text!}\\]\\(${link}\\)`, `<img src="${link}" alt="${text!}" width="\\d+">`];
  });
  const line = new RegExp(`^(?:${written.join("|")})\\r?\\n?$`);
  // Of the parts that are not Markdown, only a block of pictures, as written here, is one to change.
  const inPictures = (at: number) => {
    while (at > 0 && kinds[at - 1] === "decoration" && !isBlank(lines[at - 1])) at--;
    return lines[at]!.startsWith("<img ");
  };
  return lines.findIndex((text, at) => line.test(text) && (kinds[at] === "markdown" || kinds[at] === "decoration" && inPictures(at)));
}

/** A newer picture of a page takes the line of the earlier one, where it stands. No file is removed. */
function replaceEarlier(readme: string, shots: readonly ReadmeShot[]) {
  const sheet = page(readme);
  const { bom, lines } = sheet;
  // Every earlier line is found before any is written: a new form for one must not hide the next one in its block.
  const found = shots.map((shot) => ({ shot, at: earlierLine(sheet, shot) }));
  for (const { shot, at } of found.filter(({ at }) => at >= 0).sort((one, other) => one.at - other.at)) {
    const old = lines[at]!;
    const end = /\r?\n$/.exec(old)?.[0] ?? "";
    const eol = end || (readme.includes("\r\n") ? "\r\n" : "\n");
    const line = pictureLines([shot])[0]![0]!;
    // Markdown right beside HTML would be shown as its text, so a picture that changes form gets a paragraph of its own.
    const turned = line.startsWith("<") !== old.startsWith("<");
    // The line above may be one written just now, which ends with the empty line already.
    const apart = isBlank(lines[at - 1]) || /\n\r?\n$/.test(lines[at - 1]!);
    lines[at] = (turned && !apart ? eol : "") + line + end + (turned && !isBlank(lines[at + 1]) ? eol : "");
  }
  return { readme: bom + lines.join(""), rest: found.filter(({ at }) => at < 0).map(({ shot }) => shot) };
}

/**
 * A newer picture of a page takes the earlier one's line and every other one is inserted: the rest of what was there
 * stays, in its order. Line endings are the ones the README has at that place.
 */
export function insertPictures(original: string, file: string, language: ReadmeLanguage, all: readonly ReadmeShot[], beside?: string): string {
  if (!all.length) throw new Error("Choose a picture.");
  pictureLines(all);
  const { readme, rest: shots } = replaceEarlier(original, all);
  if (!shots.length) return readme;
  const sheet = page(readme);
  const { bom, lines } = sheet;
  const place = placeOf(sheet, file, beside);
  let { at } = place;
  // At the end of a part, the empty lines that separate it from the next one stay where they are.
  const last = place.heading === undefined || at === lines.length;
  if (last) while (at > 0 && isBlank(lines[at - 1])) at--;
  const near = [...lines.slice(0, at).reverse(), ...lines.slice(at)].find((line) => line.endsWith("\n"));
  const eol = near?.endsWith("\r\n") ? "\r\n" : "\n";
  const blocks = pictureLines(shots).map((block) => block.join(eol));
  if (place.heading !== undefined) blocks.unshift(`${"#".repeat(place.heading)} ${GALLERY_TITLE[language]}`);
  const before = lines.slice(0, at).join("");
  const after = lines.slice(at).join("");
  const text = blocks.join(eol + eol);
  if (last) {
    // A file without a final newline does not get one. An empty file and one of empty lines get a whole last line.
    const open = before !== "" && !before.endsWith("\n");
    const gap = before === "" ? "" : open ? eol + eol : eol;
    const closed = !open || after !== "";
    return bom + before + gap + text + (closed ? eol : "") + (after && !isBlank(lines[at]) ? eol : "") + after;
  }
  const gap = isBlank(lines[at - 1]) ? "" : eol;
  return bom + before + gap + text + eol + eol + after;
}
