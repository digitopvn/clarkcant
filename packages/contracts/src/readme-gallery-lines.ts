// This is a recognition rule for blocks that can be omitted, never an HTML sanitizer.
// The preview must still reject raw HTML in the remaining Markdown.
const destination = /^(?:https?:\/\/[\w.-]+(?::\d{1,5})?(?:[/?#][^\s"'<>\\]*)?|[\p{L}\p{M}\p{N}_./ %()+@~#-]+)$/iu;
const alt = /^[^<>]*$/;
const width = /^[1-9]\d{0,3}$/;
const label = /^(?:\u200d|\ufe0f|[\p{L}\p{M}\p{N}\p{Sc}\p{Extended_Pictographic}\p{Regional_Indicator} \t.,;!?|…’'"“”()&:+/%•·→–—-])+$/u;
const size = /^(?:\d{1,4}(?:px)?|\d{1,3}%)$/;
const place = /^[\w-]{1,100}$/;
const maxBlockLength = 16_384;
const maxBlockLines = 128;
const attributes: Record<string, Record<string, RegExp>> = {
  a: { href: destination, target: /^_blank$/, rel: /^(?:noopener|noreferrer|noopener noreferrer)$/, name: place, id: place, title: alt },
  img: { src: destination, alt, height: /^(?:\d{1,4}|[1-9]\d{0,3}px)$/, width: size, align: /^(?:left|right|center|middle|top|bottom)$/, title: alt },
  source: { srcset: destination, media: /^\(prefers-color-scheme: (?:dark|light)\)$/, alt, height: /^[1-9]\d{0,3}px$/ },
};
const marks = ["b", "strong", "em", "i", "kbd", "code", "small", "sub", "sup", "span"];
const children: Record<string, string[]> = {
  root: ["br", "a", "img", "picture"],
  div: ["a", "img", "picture", "br", ...marks],
  centered: ["a", "img", "picture", "br", ...marks],
  a: ["img", "picture", ...marks],
  picture: ["source", "img"],
  ...Object.fromEntries(marks.map((mark) => [mark, ["a", "img", "br", ...marks]])),
};
const centered = /^<(p|h[1-6]|div) align=(?:"center"|'center')>$/i;
const plainBlock = /^<(p|h[1-6])>$/i;
/** What starts a block of its own even in the middle of a paragraph (CommonMark, HTML blocks 1 to 6). */
const startsBlock = /^ {0,3}<(?:[!?]|\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)\b)/i;
/** Marks inside a sentence. None of them can hide what follows, so the preview only leaves the marks out. */
const inlineTag = /^<\/?(?:b|br|code|em|i|kbd|mark|s|small|strong|sub|sup|u)[ \t]*\/?>$/i;
const blank = (raw: string | undefined) => raw === undefined || /^[ \t]*(?:\r?\n)?$/.test(raw);

function unsupported(): never {
  throw new Error("Unsupported README block.");
}

/** One tag in a sentence that shows a link, a picture or an emphasis and nothing else. */
export function plainInlineHtml(tag: string): boolean {
  if (inlineTag.test(tag) || /^<\/a>$/i.test(tag)) return true;
  const match = /^<(a|img)\b([^<>]*?)\/?>$/i.exec(tag);
  const name = match?.[1]?.toLowerCase();
  if (!match || !name) return false;
  try {
    checkAttributes((match[2] ?? "").trimEnd(), attributes[name]!, ...(name === "img" ? ["src"] : []));
    return true;
  } catch {
    return false;
  }
}

function checkAttributes(raw: string, rules: Record<string, RegExp>, ...required: string[]) {
  const seen = new Set<string>();
  const attribute = /[ \t]+([a-z]+)=(?:"([^"]*)"|'([^']*)')/iy;
  while (attribute.lastIndex < raw.length) {
    const match = attribute.exec(raw);
    const name = match?.[1]?.toLowerCase();
    if (!match || !name || !Object.hasOwn(rules, name) || seen.has(name) ||
      !rules[name]?.test(match[2] ?? match[3] ?? "")) unsupported();
    seen.add(name);
  }
  if (required.some((name) => !seen.has(name))) unsupported();
}

// Only a standalone table of linked logos, linked names and plain descriptions.
// Each cell occupies one complete line so no Markdown or unrelated table can be hidden.
function sponsorTableEnd(lines: readonly string[], start: number) {
  let end = start;
  let size = 0;
  function take() {
    const raw = lines[end++];
    if (raw === undefined || end - start > maxBlockLines) unsupported();
    size += raw.length;
    if (size > maxBlockLength) unsupported();
    return raw.trim();
  }
  if (take() !== "<table>") unsupported();
  for (;;) {
    if (take() !== "<tr>") unsupported();
    const logo = /^<td\b([^<>]*)><a\b([^<>]*)><img\b([^<>]*)><\/a><\/td>$/.exec(take());
    const name = /^<td><strong><a\b([^<>]*)>([^<>]+)<\/a><\/strong><\/td>$/.exec(take());
    const description = /^<td>([^<>]+)<\/td>$/.exec(take());
    if (!logo || !name || !description || take() !== "</tr>") unsupported();
    checkAttributes(logo[1]!, { width, align: /^center$/ }, "width", "align");
    checkAttributes(logo[2]!, { href: destination, target: /^_blank$/ }, "href", "target");
    checkAttributes(logo[3]!.replace(/\/$/, "").trimEnd(), { src: destination, alt, width }, "src", "alt", "width");
    checkAttributes(name[1]!, { href: destination }, "href");
    if (!label.test(name[2]!.trim()) || !label.test(description[1]!.trim())) unsupported();
    if (lines[end]?.trim() === "</table>") {
      take();
      if (!blank(lines[end])) unsupported();
      return end;
    }
    if (blank(lines[end])) take();
  }
}

// A short, blank-line-delimited group of centered paragraphs/headings and breaks.
// Only plain labels, links and pictures can occur inside. No Markdown can be swallowed.
function decorationEnd(lines: readonly string[], start: number) {
  const stack: string[] = [];
  let size = 0;
  let i = start;
  for (; i < lines.length; i++) {
    const raw = lines[i] ?? "";
    const empty = blank(raw);
    if (empty && !stack.length) break;
    size += raw.length;
    if (size > maxBlockLength || i - start >= maxBlockLines) unsupported();
    if (empty) {
      // Some projects leave an empty centered heading between the logo and the body.
      if (stack.length === 1 && stack[0]?.startsWith("h") && centered.test(lines[i - 1]?.trim() ?? "") &&
        lines[i + 1]?.trim() === `</${stack[0]}>`) continue;
      unsupported();
    }
    const line = raw.trim();
    if (!line || /^(?:-+$|[-+]\s|\d+[.)]\s)/.test(line)) unsupported();
    // In HTML a new paragraph implicitly ends the preceding one. Accept the bare
    // separator only between centered paragraphs, never before Markdown.
    if (line === "<p>" && stack.length === 1 && stack[0] === "p") {
      const next = blank(lines[i + 1]) ? lines[i + 2] : lines[i + 1];
      if (!/^ {0,3}<p /i.test(next ?? "")) unsupported();
      stack.pop();
      continue;
    }
    for (const token of line.match(/<[^<>]*>|[^<]+|</g) ?? []) {
      const parent = stack.at(-1);
      if (!token.trim()) continue;
      if (!token.startsWith("<")) {
        if (!parent || parent === "picture" || !label.test(token)) unsupported();
        continue;
      }
      if (token.startsWith("</")) {
        if (!parent || token.toLowerCase() !== `</${parent}>`) unsupported();
        stack.pop();
        continue;
      }
      const opening = centered.exec(token) ?? (parent === "div" ? plainBlock.exec(token) : null);
      if ((!parent || (parent === "div" && opening?.[1]?.toLowerCase() !== "div")) && opening?.[1]) {
        stack.push(opening[1].toLowerCase());
        continue;
      }
      const match = /^<(a|b|strong|em|i|kbd|code|small|sub|sup|span|picture|source|img|br)\b([^<>]*)>$/i.exec(token);
      const tag = match?.[1]?.toLowerCase();
      const context = parent !== undefined && /^(?:p|h[1-6])$/.test(parent) ? "centered" : parent ?? "root";
      if (!match || !tag || !children[context]?.includes(tag)) unsupported();
      const attrs = match[2] ?? "";
      const raw = attrs.replace(/\/$/, "").trimEnd();
      const rules = attributes[tag];
      if (rules) checkAttributes(raw, rules, ...(tag === "a" ? [] : [tag === "img" ? "src" : "srcset"]));
      else if (raw) unsupported();
      if (tag === "a" || tag === "picture" || marks.includes(tag)) {
        if (attrs.endsWith("/")) unsupported();
        stack.push(tag);
      }
    }
  }
  if (stack.length) unsupported();
  return i;
}

/** The code fence that is open after this line. Words between backticks on one line open none, and only a bare mark closes one. */
function fenceAfter(line: string, open: string | undefined) {
  const mark = /^(?:`{3,}|~{3,})/.exec(line)?.[0];
  if (!mark) return open;
  const rest = line.slice(mark.length).trim();
  if (open !== undefined) return mark.startsWith(open) && !rest ? undefined : open;
  return mark.startsWith("`") && rest.includes("`") ? undefined : mark;
}

// `<div align="center">` on a line of its own only centers the Markdown between it and its `</div>`. Both lines are
// left out of the preview and everything between them stays Markdown.
function centeredMarkdownEnd(lines: readonly string[], start: number): number | undefined {
  if (!/^ {0,3}<div align=(?:"center"|'center')>[ \t]*(?:\r?\n)?$/i.test(lines[start] ?? "") || !blank(lines[start + 1])) return;
  let fence: string | undefined;
  for (let i = start + 1; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    fence = fenceAfter(line, fence);
    if (fence !== undefined || !/<\/?div\b/i.test(line)) continue;
    return /^<\/div>$/i.test(line) && blank(lines[i - 1]) && blank(lines[i + 1]) ? i : undefined;
  }
  return;
}

// A folded part is left out as a whole, with its Markdown: a picture is never placed where nobody sees it.
function foldedEnd(lines: readonly string[], start: number) {
  let fence: string | undefined;
  for (let i = start + 1; i < lines.length; i++) {
    const line = (lines[i] ?? "").trim();
    fence = fenceAfter(line, fence);
    if (fence !== undefined || !/<\/?details\b/i.test(line)) continue;
    if (!/^<\/details>$/i.test(line) || !blank(lines[i + 1])) unsupported();
    return i + 1;
  }
  return unsupported();
}

// A note to the authors over several lines. One that holds a heading or a tag may be a part taken out of the page, and
// where it really ends is then not worth guessing.
function noteEnd(lines: readonly string[], start: number) {
  for (let i = start; i < lines.length && i - start < maxBlockLines; i++) {
    const line = (lines[i] ?? "").trim();
    const text = i === start ? line.slice(4) : line;
    if (/^#|[<]|!\[|^(?:`{3}|~{3})/.test(text)) unsupported();
    if (text.includes("-->")) return text.endsWith("-->") && text.indexOf("-->") === text.length - 3 ? i + 1 : unsupported();
  }
  return unsupported();
}

// Settings for a site generator at the top of the file: `name: value` lines, lists and nested lines between two marks.
function settingsEnd(lines: readonly string[]) {
  const mark = (lines[0] ?? "").trim();
  for (let i = 1; i < lines.length && i <= maxBlockLines; i++) {
    const line = (lines[i] ?? "").trimEnd();
    if (line === mark) return i > 1 ? i + 1 : unsupported();
    if (!/^(?:[\w-]+[ \t]*[:=](?:[ \t].*)?|[ \t]+\S.*|-[ \t]+\S.*|)$/.test(line)) unsupported();
  }
  return unsupported();
}

/** Keep original lines for insertion and collision checks. Only decoration is omitted from the offline preview. */
export function readmeGalleryLines(readme: string) {
  if (readme.includes("\0") || /\r(?!\n)/.test(readme)) throw new Error("Unsupported README text.");
  const bom = readme.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = readme.slice(bom.length).split(/(?<=\n)/);
  const kinds = new Array<"markdown" | "code" | "decoration">(lines.length).fill("markdown");
  let fence: string | undefined;
  let centeredEnd: number | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").replace(/\r?\n$/, "");
    if (i === 0 && /^(?:---|\+\+\+)[ \t]*$/.test(line)) {
      const end = settingsEnd(lines);
      kinds.fill("decoration", 0, end);
      i = end - 1;
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})([\s\S]*)$/.exec(line);
    if (fence || marker) {
      kinds[i] = "code";
      if (!fence) fence = marker?.[1];
      else if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = undefined;
      continue;
    }
    if (i === centeredEnd) {
      kinds[i] = "decoration";
      centeredEnd = undefined;
      continue;
    }
    if (blank(lines[i - 1]) && centeredEnd === undefined && (centeredEnd = centeredMarkdownEnd(lines, i)) !== undefined) {
      kinds[i] = "decoration";
      continue;
    }
    if (/^ {0,3}<details>[ \t]*$/i.test(line) && blank(lines[i - 1])) {
      const end = foldedEnd(lines, i);
      kinds.fill("decoration", i, end);
      i = end - 1;
      continue;
    }
    if (/^ {0,3}<!--/.test(line) && !line.includes("-->") && blank(lines[i - 1])) {
      const end = noteEnd(lines, i);
      kinds.fill("decoration", i, end);
      i = end - 1;
      continue;
    }
    if (/^ {0,3}<(?:a|img|picture)\b/i.test(line) && blank(lines[i - 1])) {
      // A line that goes on with other words is a sentence. The preview reads those tags one by one.
      let end: number | undefined;
      try {
        end = decorationEnd(lines, i);
      } catch {
        continue;
      }
      kinds.fill("decoration", i, end);
      i = end - 1;
      continue;
    }
    // The rest of a sentence, or one that begins with a link or a mark. The preview refuses any other tag in it.
    const sentence = blank(lines[i - 1])
      ? /^ {0,3}(?:<https?:\/\/[^\s<>]+>|<(?:b|code|em|i|kbd|mark|s|small|strong|sub|sup|u)>)/i.test(line)
      : /^ {0,3}</.test(line) && !startsBlock.test(line);
    if (sentence && line.lastIndexOf("<!--") <= line.lastIndexOf("-->")) continue;
    if (/^ {0,3}<(?:p|h[1-6]|br|table|div)\b/i.test(line) && blank(lines[i - 1])) {
      const end = /^ {0,3}<table\b/i.test(line) ? sponsorTableEnd(lines, i) : decorationEnd(lines, i);
      kinds.fill("decoration", i, end);
      i = end - 1;
      continue;
    }
    if ((/^ {0,3}</.test(line) && !/^ {0,3}<!--(?:(?!-->).)*-->[ \t]*$/.test(line)) ||
      line.lastIndexOf("<!--") > line.lastIndexOf("-->")) unsupported();
  }
  if (fence) throw new Error("Unclosed README code fence.");
  return { bom, lines, kinds };
}
