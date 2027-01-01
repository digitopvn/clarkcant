/* A frame drawn on a 2D canvas, for PNG export. It follows the DOM drawing: same order, radii, font and line height. */

export const FONT = "'Plus Jakarta Sans', system-ui, sans-serif";

/** The lines a text layer is drawn in: broken at spaces where the next word would pass its width. */
export function lines(context, text, width) {
  const out = [];
  for (const paragraph of String(text).split("\n")) {
    let line = "";
    for (const word of paragraph.split(" ")) {
      const next = line === "" ? word : `${line} ${word}`;
      if (line !== "" && context.measureText(next).width > width) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

function box(context, x, y, w, h, radius) {
  context.beginPath();
  context.roundRect(x, y, w, h, Math.min(radius, w / 2, h / 2));
}

export function paintFrame(context, frame, x = 0, y = 0) {
  context.save();
  context.translate(x, y);
  box(context, 0, 0, frame.w, frame.h, 0);
  context.fillStyle = frame.fill;
  context.fill();
  context.clip();
  for (const layer of frame.layers) {
    if (layer.type === "ellipse") {
      context.beginPath();
      context.ellipse(layer.x + layer.w / 2, layer.y + layer.h / 2, layer.w / 2, layer.h / 2, 0, 0, Math.PI * 2);
      context.fillStyle = layer.fill;
      context.fill();
      continue;
    }
    if (layer.type !== "text") {
      box(context, layer.x, layer.y, layer.w, layer.h, layer.radius);
      context.fillStyle = layer.fill;
      context.fill();
    }
    if (layer.text === undefined) continue;
    const centred = layer.type === "button";
    context.fillStyle = centred ? layer.color : layer.fill;
    context.font = `${String(layer.weight)} ${String(layer.size)}px ${FONT}`;
    context.textBaseline = "middle";
    context.textAlign = centred ? "center" : "left";
    const height = layer.size * 1.25;
    const rows = lines(context, layer.text, layer.w);
    const top = centred ? layer.y + (layer.h - rows.length * height) / 2 : layer.y;
    rows.forEach((row, index) => context.fillText(row, centred ? layer.x + layer.w / 2 : layer.x, top + height * (index + 0.5)));
  }
  context.restore();
}

/** PNG bytes of `frames` laid out as they are on the page, at twice the size unless that would pass `edge` pixels. */
export async function framesToPng(frames, bounds, edge = 8192) {
  const scale = Math.min(2, edge / Math.max(bounds.w, bounds.h));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bounds.w * scale));
  canvas.height = Math.max(1, Math.round(bounds.h * scale));
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  for (const frame of frames) paintFrame(context, frame, frame.x - bounds.x, frame.y - bounds.y);
  const blob = await new Promise((resolve, reject) => canvas.toBlob((made) => (made === null ? reject(new Error("no image")) : resolve(made)), "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
}
