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

// XML's white space, which is less than JavaScript's `\s`.
const S = "[ \\t\\r\\n]";
const NAME = "[A-Za-z_][\\w.-]*(?::[A-Za-z_][\\w.-]*)?";
const VALUE = `(?:"[^"<]*"|'[^'<]*')`;
const quoted = (value: string): string => `(?:"${value}"|'${value}')`;

const DECLARATION = new RegExp(
  `\\uFEFF?(?:<\\?xml${S}+version${S}*=${S}*${quoted("1\\.0")}` +
    `(?:${S}+encoding${S}*=${S}*${quoted("[Uu][Tt][Ff]-8")})?` +
    `(?:${S}+standalone${S}*=${S}*${quoted("(?:yes|no)")})?${S}*\\?>)?`,
  "uy",
);
const COMMENT = /<!--[\s\S]*?-->/uy;
const CLOSE = new RegExp(`</(${NAME})${S}*>`, "uy");
const OPEN = new RegExp(`<(${NAME})((?:${S}+${NAME}${S}*=${S}*${VALUE})*)${S}*(/?)>`, "uy");
const ATTRIBUTE = new RegExp(`(${NAME})${S}*=${S}*(?:"([^"]*)"|'([^']*)')`, "gu");
const WORDS = /[^<]+/uy;
const BLANK = new RegExp(`^${S}*$`, "u");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** The attributes of one start tag, or undefined when a name repeats or a value holds another reference. */
function attributesOf(source: string): Map<string, string> | undefined {
  const attributes = new Map<string, string>();
  for (const [, name = "", double, single] of source.matchAll(ATTRIBUTE)) {
    const written = double ?? single ?? "";
    if (attributes.has(name) || /&(?!(?:amp|lt|gt|quot|apos);)/u.test(written)) return undefined;
    attributes.set(name, written.replace(/&(amp|lt|gt|quot|apos);/gu, (_, entity: string) => ENTITIES[entity] ?? ""));
  }
  return attributes;
}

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
      const [, name = "", source = "", selfClosing] = start;
      const attributes = attributesOf(source);
      // One root.
      if (attributes === undefined || (open.length === 0 && rooted)) return false;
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
