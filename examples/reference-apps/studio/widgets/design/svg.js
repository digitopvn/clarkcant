/*
 * A frame as SVG, drawn from the same layers paint.js draws, so the copy stays sharp at any size and its words stay
 * text. Lines are broken where the canvas breaks them; the font is named, not carried, so a viewer without it uses its
 * own.
 */

import { FONT, lines } from "./paint.js";

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
/** Control characters, which pasted text can carry, are left out: XML cannot hold most of them and the node refuses all. */
const REFUSED = /[^\t\n\r\x20-\x7E\xA0-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
/** Markup characters escaped. */
const escape = (value) => String(value).replace(REFUSED, "").replace(/[&<>"]/gu, (char) => ENTITIES[char]);
const number = (value) => String(Math.round(value * 100) / 100);

const attributes = (values) =>
  Object.entries(values)
    .map(([name, value]) => ` ${name}="${escape(typeof value === "number" ? number(value) : value)}"`)
    .join("");
const tag = (name, values, body) => `<${name}${attributes(values)}${body === undefined ? "/>" : `>${body}</${name}>`}`;

function layerMarkup(context, layer) {
  if (layer.type === "ellipse") {
    return tag("ellipse", { cx: layer.x + layer.w / 2, cy: layer.y + layer.h / 2, rx: layer.w / 2, ry: layer.h / 2, fill: layer.fill });
  }
  let markup = "";
  if (layer.type !== "text") {
    const radius = Math.min(layer.radius, layer.w / 2, layer.h / 2);
    markup += tag("rect", { x: layer.x, y: layer.y, width: layer.w, height: layer.h, ...(radius > 0 ? { rx: radius } : {}), fill: layer.fill });
  }
  if (layer.text === undefined) return markup;
  const centred = layer.type === "button";
  context.font = `${String(layer.weight)} ${String(layer.size)}px ${FONT}`;
  const height = layer.size * 1.25;
  const rows = lines(context, layer.text, layer.w);
  const top = centred ? layer.y + (layer.h - rows.length * height) / 2 : layer.y;
  const spans = rows
    .map((row, index) => tag("tspan", { x: centred ? layer.x + layer.w / 2 : layer.x, y: top + height * (index + 0.5) }, escape(row)))
    .join("");
  return (
    markup +
    tag(
      "text",
      {
        "font-family": FONT,
        "font-size": layer.size,
        "font-weight": layer.weight,
        fill: centred ? layer.color : layer.fill,
        "dominant-baseline": "central",
        ...(centred ? { "text-anchor": "middle" } : {}),
      },
      spans,
    )
  );
}

/**
 * The SVG text of `frames` laid out as they are on the page. `context` is a 2D context, used only to measure text for
 * the line breaks.
 */
export function framesToSvg(frames, bounds, context) {
  const drawn = frames.map((frame, index) => {
    const id = `frame-${String(index + 1)}`;
    const clip = tag("clipPath", { id }, tag("rect", { width: frame.w, height: frame.h }));
    const inside = tag("rect", { width: frame.w, height: frame.h, fill: frame.fill }) + frame.layers.map((layer) => layerMarkup(context, layer)).join("");
    return clip + tag("g", { transform: `translate(${number(frame.x - bounds.x)} ${number(frame.y - bounds.y)})`, "clip-path": `url(#${id})` }, inside);
  });
  return tag(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      width: bounds.w,
      height: bounds.h,
      viewBox: `0 0 ${number(bounds.w)} ${number(bounds.h)}`,
      "xml:space": "preserve",
    },
    drawn.join(""),
  );
}
