/**
 * A strict reader for the XML a widget hands over to be saved. It takes the plain spelling only, so what it accepts is
 * read the same way by whatever opens the file: UTF-8 with no other encoding declared, no document type, no CDATA
 * section, no processing instruction, no control character, and no entity in an attribute beyond the five XML defines.
 * Anything else is refused rather than interpreted.
 */

export interface XmlElement {
  name: string;
  /** Attribute names as written to their values, entities replaced. */
  attributes: ReadonlyMap<string, string>;
  /** The name of the element this one is in, or undefined for the root. */
  parent: string | undefined;
}

/**
 * A character XML cannot hold, or a control character other than tab, line feed and carriage return. An encoding such as
 * ISO-2022 switches on an escape character, so none is let through wherever it sits.
 */
const REFUSED_CHARACTER = /[^\t\n\r\u0020-\u007E\u00A0-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;

// The patterns that read the markup have no `u` flag. With it, on a file that holds a letter outside Latin-1, each keeps a
// step for every character it passes and a long run exhausts the stack. None of them needs it: all they name is ASCII.

// XML's white space, which is less than JavaScript's `\s`.
const S = "[ \\t\\r\\n]";
const NAME = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?";
const quoted = (value: string): string => `(?:"${value}"|'${value}')`;

const DECLARATION = new RegExp(
  `\\uFEFF?(?:<\\?xml${S}+version${S}*=${S}*${quoted("1\\.0")}` +
    `(?:${S}+encoding${S}*=${S}*${quoted("[Uu][Tt][Ff]-8")})?` +
    `(?:${S}+standalone${S}*=${S}*${quoted("(?:yes|no)")})?${S}*\\?>)?`,
  "y",
);
const COMMENT = /<!--[\s\S]*?-->/y;
const CLOSE = new RegExp(`</(${NAME})${S}*>`, "y");
// A start tag is read in pieces: one pattern repeated over all its attributes runs out of stack on a long enough tag.
const OPEN = new RegExp(`<(${NAME})`, "y");
const ATTRIBUTE = new RegExp(`${S}+(${NAME})${S}*=${S}*(?:"([^"<]*)"|'([^'<]*)')`, "y");
const OPEN_END = new RegExp(`${S}*(/?)>`, "y");
/** More than any element the studio editors write, and few enough to hold. */
const ATTRIBUTES_MAX = 1_000;
const WORDS = /[^<]+/y;
const BLANK = new RegExp(`^${S}*$`);

/**
 * The five references as the characters they stand for, `&amp;` last so what it yields is not read again. Plain string
 * replacements: a callback for each of millions of references holds far more memory than the file.
 */
const decoded = (written: string): string =>
  written.replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&apos;/gu, "'").replace(/&amp;/gu, "&");

/**
 * Whether `text` is one well-formed element tree in the plain spelling above, every element of which `accept` takes.
 * `comments` lets comments through.
 */
export function readStrictXml(text: string, options: { comments: boolean }, accept: (element: XmlElement) => boolean): boolean {
  if (REFUSED_CHARACTER.test(text)) return false;
  let at = 0;
  const take = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match !== null) at = pattern.lastIndex;
    return match;
  };

  const open: string[] = [];
  let rooted = false;
  take(DECLARATION);
  while (at < text.length) {
    if (options.comments && take(COMMENT) !== null) continue;
    const close = take(CLOSE);
    if (close !== null) {
      if (open.pop() !== close[1]) return false;
      continue;
    }
    const start = take(OPEN);
    if (start !== null) {
      const name = start[1] ?? "";
      const attributes = new Map<string, string>();
      for (let one = take(ATTRIBUTE); one !== null; one = take(ATTRIBUTE)) {
        const [, attribute = "", double, single] = one;
        const written = double ?? single ?? "";
        if (attributes.size === ATTRIBUTES_MAX || attributes.has(attribute) || /&(?!(?:amp|lt|gt|quot|apos);)/u.test(written)) return false;
        attributes.set(attribute, decoded(written));
      }
      const selfClosing = take(OPEN_END)?.[1];
      // The tag ends here or is not one, and there is one root.
      if (selfClosing === undefined || (open.length === 0 && rooted)) return false;
      if (!accept({ name, attributes, parent: open.at(-1) })) return false;
      rooted = true;
      if (selfClosing !== "/") open.push(name);
      continue;
    }
    // Words between tags; a `<` that started none of the above ends it, such as a document type or a CDATA section.
    const words = take(WORDS);
    if (words === null || (open.length === 0 && !BLANK.test(words[0]))) return false;
  }
  return rooted && open.length === 0;
}
