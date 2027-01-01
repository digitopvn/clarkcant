/**
 * Whether SVG text is a drawing and nothing that runs or fetches when the saved file is opened.
 *
 * A widget is untrusted code, and the person opens what it saved outside ClarkCant, often in a browser, which runs an
 * SVG's scripts and loads what its styling names. So this reads a strict grammar (`readStrictXml`) against a list of
 * drawing elements and a list of CSS functions, and refuses whatever is not plainly one of them.
 */

import { readStrictXml, type XmlElement } from "./strict-xml.ts";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

const ELEMENTS = new Set([
  "svg", "g", "defs", "title", "desc", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text",
  "tspan", "textPath", "clipPath", "mask", "pattern", "linearGradient", "radialGradient", "stop", "marker", "symbol", "use",
]);

/**
 * The functions an attribute value may call: colours, transforms, and `url()` to something in the same file. Every other
 * one is refused, since several load an address from a string (`image-set`, `-webkit-image-set`, `cross-fade`, `image`),
 * and a browser keeps gaining more.
 */
const CSS_FUNCTIONS = new Set([
  "url", "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color",
  "matrix", "translate", "translatex", "translatey", "scale", "scalex", "scaley", "rotate", "skew", "skewx", "skewy",
]);

const NAME_CHARACTER = /[-\w\u0080-\uFFFF]/;

/**
 * Whether every `(` in `value` calls one of those functions, so a bare `(` is refused too. Read backwards from each one:
 * a pattern matched forwards takes the square of a long name's length, and a widget chooses the length.
 */
function callsOnlyListedFunctions(value: string): boolean {
  for (let bracket = value.indexOf("("); bracket !== -1; bracket = value.indexOf("(", bracket + 1)) {
    let start = bracket;
    while (start > 0 && NAME_CHARACTER.test(value.charAt(start - 1))) start -= 1;
    if (!CSS_FUNCTIONS.has(value.slice(start, bracket).toLowerCase())) return false;
  }
  return true;
}

function staticAttributes(attributes: ReadonlyMap<string, string>): boolean {
  for (const [name, value] of attributes) {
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
    // A CSS escape could spell what the checks below look for.
    if (value.includes("\\")) return false;
    if ((key === "href" || key.endsWith(":href")) && !value.startsWith("#")) return false;
    if (!callsOnlyListedFunctions(value)) return false;
    // No `u` flag on what reads a value the widget chose the length of (`strict-xml.ts`).
    if (/url\((?![ \t\r\n]*["']?#)/i.test(value)) return false;
  }
  return true;
}

export function isStaticSvg(text: string): boolean {
  return readStrictXml(text, { comments: true }, ({ name, attributes, parent }: XmlElement) => {
    // The one root is the drawing.
    if (parent === undefined && name !== "svg") return false;
    return ELEMENTS.has(name) && staticAttributes(attributes);
  });
}
