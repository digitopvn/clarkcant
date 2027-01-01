/**
 * Whether SVG text is a drawing and nothing that runs or fetches when the saved file is opened.
 *
 * A widget is untrusted code, and the person opens what it saved outside ClarkCant, often in a browser, which runs an
 * SVG's scripts. So this reads a strict grammar (`readStrictXml`) against a list of drawing elements, and refuses
 * whatever is not plainly one of them.
 */

import { readStrictXml, type XmlElement } from "./strict-xml.ts";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

const ELEMENTS = new Set([
  "svg", "g", "defs", "title", "desc", "rect", "circle", "ellipse", "line", "polyline", "polygon", "path", "text",
  "tspan", "textPath", "clipPath", "mask", "pattern", "linearGradient", "radialGradient", "stop", "marker", "symbol", "use",
]);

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
    if (/url\((?![ \t\r\n]*["']?#)/iu.test(value)) return false;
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
