/*
 * A slide drawn on a 1280×720 canvas. The editor's preview, presenting and the exports all draw with this one function,
 * so what is shown is what is exported.
 */

export const WIDTH = 1280;
export const HEIGHT = 720;
const FONT = "'Plus Jakarta Sans', system-ui, sans-serif";
const THEMES = {
  dark: { background: "#0b0e14", text: "#f5f4ff", muted: "#b6b2cf", accent: "#8e6cff" },
  light: { background: "#ffffff", text: "#16141f", muted: "#5f5b72", accent: "#5b3fd0" },
};

function wrap(context, text, width) {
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

/** Draw wrapped text downward from `y` and answer where it ended. Rows past the bottom edge are left out. */
function block(context, text, x, y, width, size, lineHeight = 1.3) {
  let at = y;
  for (const row of wrap(context, text, width)) {
    if (at + size > HEIGHT - 40) break;
    context.fillText(row, x, at);
    at += size * lineHeight;
  }
  return at;
}

export function paintSlide(context, slide, theme, number) {
  const colors = THEMES[theme] ?? THEMES.dark;
  context.save();
  context.fillStyle = colors.background;
  context.fillRect(0, 0, WIDTH, HEIGHT);
  context.textBaseline = "top";
  context.textAlign = "left";
  context.fillStyle = colors.accent;
  context.fillRect(96, 80, 72, 8);
  const font = (weight, size, style = "") => {
    context.font = `${style} ${String(weight)} ${String(size)}px ${FONT}`.trim();
  };
  if (slide.layout === "title") {
    font(800, 72);
    context.fillStyle = colors.text;
    const end = block(context, slide.title, 96, 240, 1088, 72, 1.15);
    font(400, 32);
    context.fillStyle = colors.muted;
    block(context, slide.body, 96, end + 24, 1000, 32);
  } else if (slide.layout === "quote") {
    font(600, 48, "italic");
    context.fillStyle = colors.text;
    const end = block(context, `“${slide.body}”`, 96, 176, 1088, 48, 1.35);
    font(400, 28);
    context.fillStyle = colors.muted;
    block(context, slide.title, 96, end + 24, 1000, 28);
  } else {
    font(800, 52);
    context.fillStyle = colors.text;
    let y = block(context, slide.title, 96, 128, 1088, 52, 1.2) + 36;
    font(400, 32);
    for (const line of slide.body.split("\n").filter((entry) => entry.trim() !== "")) {
      if (y + 32 > HEIGHT - 40) break;
      context.fillStyle = colors.accent;
      context.beginPath();
      context.arc(108, y + 17, 7, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = colors.muted;
      y = block(context, line, 140, y, 1040, 32) + 14;
    }
  }
  if (number !== undefined) {
    font(500, 20);
    context.fillStyle = colors.muted;
    context.textAlign = "right";
    context.fillText(String(number), WIDTH - 48, HEIGHT - 52);
  }
  context.restore();
}

/** A canvas holding one slide, drawn at `scale` times 1280×720. */
export function slideCanvas(slide, theme, number, scale = 1) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(WIDTH * scale);
  canvas.height = Math.round(HEIGHT * scale);
  const context = canvas.getContext("2d");
  context.scale(scale, scale);
  paintSlide(context, slide, theme, number);
  return canvas;
}

export async function canvasBytes(canvas, type, quality) {
  const blob = await new Promise((resolve, reject) => canvas.toBlob((made) => (made === null ? reject(new Error("no image")) : resolve(made)), type, quality));
  return new Uint8Array(await blob.arrayBuffer());
}
