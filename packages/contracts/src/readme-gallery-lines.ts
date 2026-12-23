// This is a recognition rule for blocks that can be omitted, never an HTML sanitizer.
// The preview must still reject raw HTML in the remaining Markdown.
const destination = /^(?:https?:\/\/[\w.-]+(?::\d{1,5})?(?:[/?#][^\s"'<>\\]*)?|[\w./-]+)$/i;
const alt = /^[^<>]*$/;
const width = /^[1-9]\d{0,3}$/;
const label = /^[\p{L}\p{M}\p{N} \t.,!?|…’'()&:+/-]+$/u;
const maxBlockLength = 16_384;
const maxBlockLines = 128;
const attributes: Record<string, Record<string, RegExp>> = {
  a: { href: destination, target: /^_blank$/, rel: /^(?:noopener|noreferrer|noopener noreferrer)$/ },
  img: { src: destination, alt, height: /^(?:\d{1,4}|[1-9]\d{0,3}px)$/, width: /^\d{1,4}$/ },
  source: { srcset: destination, media: /^\(prefers-color-scheme: (?:dark|light)\)$/, alt, height: /^[1-9]\d{0,3}px$/ },
};
const children: Record<string, string[]> = {
  root: ["br"],
  centered: ["a", "b", "img", "picture", "br"],
  a: ["img", "picture", "b"],
  picture: ["source", "img"],
};
const centered = /^<(p|h[1-6]) align=(?:"center"|'center')>$/i;
const blank = (raw: string | undefined) => raw === undefined || /^[ \t]*(?:\r?\n)?$/.test(raw);

function unsupported(): never {
  throw new Error("Unsupported README block.");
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
      const opening = centered.exec(token);
      if (!parent && opening?.[1]) {
        stack.push(opening[1].toLowerCase());
        continue;
      }
      const match = /^<(a|b|picture|source|img|br)\b([^<>]*)>$/i.exec(token);
      const tag = match?.[1]?.toLowerCase();
      const context = stack.length === 1 ? "centered" : parent ?? "root";
      if (!match || !tag || !children[context]?.includes(tag)) unsupported();
      const attrs = match[2] ?? "";
      const raw = attrs.replace(/\/$/, "").trimEnd();
      const rules = attributes[tag];
      if (rules) checkAttributes(raw, rules, tag === "a" ? "href" : tag === "img" ? "src" : "srcset");
      else if (raw) unsupported();
      if (tag === "a" || tag === "b" || tag === "picture") {
        if (attrs.endsWith("/")) unsupported();
        stack.push(tag);
      }
    }
  }
  if (stack.length) unsupported();
  return i;
}

/** Keep original lines for insertion and collision checks. Only decoration is omitted from the offline preview. */
export function readmeGalleryLines(readme: string) {
  if (readme.includes("\0") || /\r(?!\n)/.test(readme)) throw new Error("Unsupported README text.");
  const bom = readme.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = readme.slice(bom.length).split(/(?<=\n)/);
  const kinds = new Array<"markdown" | "code" | "decoration">(lines.length).fill("markdown");
  let fence: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = (lines[i] ?? "").replace(/\r?\n$/, "");
    const marker = /^ {0,3}(`{3,}|~{3,})([\s\S]*)$/.exec(line);
    if (fence || marker) {
      kinds[i] = "code";
      if (!fence) fence = marker?.[1];
      else if (marker?.[1]?.startsWith(fence) && !marker[2]?.trim()) fence = undefined;
      continue;
    }
    if (/^ {0,3}<(?:p|h[1-6]|br|table)\b/i.test(line) && blank(lines[i - 1])) {
      const end = /^ {0,3}<table\b/i.test(line) ? sponsorTableEnd(lines, i) : decorationEnd(lines, i);
      kinds.fill("decoration", i, end);
      i = end - 1;
      continue;
    }
    if ((/^ {0,3}</.test(line) && !/^ {0,3}<!--(?:(?!-->).)*-->[ \t]*$/.test(line)) ||
      line.lastIndexOf("<!--") > line.lastIndexOf("-->") ||
      (i === 0 && /^(?:---|\+\+\+)[ \t]*$/.test(line))) unsupported();
  }
  if (fence) throw new Error("Unclosed README code fence.");
  return { bom, lines, kinds };
}
