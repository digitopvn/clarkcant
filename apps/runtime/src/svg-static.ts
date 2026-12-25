/**
 * Whether SVG text is a drawing and nothing that runs or fetches when the saved file is opened.
 *
 * A widget is untrusted code, and the person opens what it saved outside ClarkCant, often in a browser, which runs an
 * SVG's scripts. So this reads a strict grammar against a list of drawing elements and refuses whatever is not plainly
 * one of them: an unusual spelling is refused, never interpreted.
 */

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

const ELEMENTS = new Set([
  "svg", "g", "defs", "title", "desc", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text",
  "tspan", "textPath", "clipPath", "mask", "pattern", "linearGradient", "radialGradient", "stop", "marker", "symbol", "use",
]);

/** The attributes of one start tag as the grammar takes them: each value quoted, with no `<` in it. */
function staticAttributes(source: string): boolean {
  for (const [, name = "", double, single] of source.matchAll(/([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    const value = double ?? single ?? "";
    const key = name.toLowerCase();
    if (key.startsWith("on") || key === "style" || key === "xml:base") return false;
    if (key === "xmlns") {
      if (value !== SVG_NAMESPACE) return false;
      continue;
    }
    if (key.startsWith("xmlns:")) {
      if (key !== "xmlns:xlink" || value !== XLINK_NAMESPACE) return false;
      continue;
    }
    // A CSS escape or a numbered character reference could spell what the checks below look for.
    if (value.includes("\\") || /&(?!(?:amp|lt|gt|quot|apos);)/u.test(value)) return false;
    if ((key === "href" || key.endsWith(":href")) && !value.startsWith("#")) return false;
    if (/url\((?!\s*(?:&quot;|&apos;|["'])?#)/iu.test(value)) return false;
  }
  return true;
}

export function isStaticSvg(text: string): boolean {
  let at = 0;
  const take = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (match !== null) at = pattern.lastIndex;
    return match;
  };

  let depth = 0;
  let rooted = false;
  take(/\uFEFF?\s*(?:<\?xml\s[^<>]*\?>)?/uy);
  while (at < text.length) {
    if (take(/<!--[\s\S]*?-->/uy) !== null) continue;
    if (take(/<\/[A-Za-z][\w.-]*\s*>/uy) !== null) {
      if (depth === 0) return false;
      depth -= 1;
      continue;
    }
    const open = take(/<([A-Za-z][\w.-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/uy);
    if (open !== null) {
      const [, name = "", attributes = "", selfClosing] = open;
      if (!ELEMENTS.has(name) || !staticAttributes(attributes)) return false;
      // One root, and it is the drawing.
      if (depth === 0 && (rooted || name !== "svg")) return false;
      rooted = true;
      if (selfClosing !== "/") depth += 1;
      continue;
    }
    // Words between tags; a `<` that started none of the above ends it, such as a doctype or a CDATA section.
    const words = take(/[^<]+/uy);
    if (words === null || (depth === 0 && words[0].trim() !== "")) return false;
  }
  return rooted && depth === 0;
}
