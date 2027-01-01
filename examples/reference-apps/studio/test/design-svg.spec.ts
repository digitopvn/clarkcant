import { describe, expect, it } from "vitest";

import { isStaticSvg } from "../../../../apps/runtime/src/svg-static.ts";
import { addFrame, boundsOf, emptyDoc } from "../widgets/design/design-core.js";
import { framesToSvg } from "../widgets/design/svg.js";

/** A measure as regular as a typewriter: ten units a character, so the line breaks do not depend on a font. */
const context = { font: "", measureText: (text: string) => ({ width: [...text].length * 10 }) };

const drawing = () => {
  const made = addFrame(emptyDoc("Màn hình"), "p0", {
    name: "Chọn giọng",
    w: 390,
    h: 844,
    fill: "#0b0e14",
    layers: [
      { type: "rect", x: 16, y: 16, w: 358, h: 120, radius: 12, fill: "#1b1f2a" },
      { type: "ellipse", x: 20, y: 200, w: 80, h: 60, fill: "#82f4ff" },
      { type: "text", x: 16, y: 300, w: 120, h: 64, text: 'Giọng <đọc> & "kể"', size: 18, fill: "#f5f4ff" },
      { type: "button", x: 16, y: 500, w: 358, h: 48, text: "Tiếp tục" },
    ],
  });
  if (made?.id === undefined) throw new Error("no frame");
  return made.doc.pages[0]!.frames;
};

describe("a frame as SVG", () => {
  const frames = drawing();
  const svg = framesToSvg(frames, boundsOf(frames), context);

  it("is an SVG the node takes, sized to what it draws", () => {
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="390" height="844" viewBox="0 0 390 844"/u);
    expect(svg.endsWith("</svg>")).toBe(true);
  });

  it("draws each layer as its own shape, inside a clip the size of the frame", () => {
    expect(svg).toContain('<clipPath id="frame-1"><rect width="390" height="844"/></clipPath>');
    expect(svg).toContain('<rect x="16" y="16" width="358" height="120" rx="12" fill="#1b1f2a"/>');
    expect(svg).toContain('<ellipse cx="60" cy="230" rx="40" ry="30" fill="#82f4ff"/>');
    expect(svg).toContain('clip-path="url(#frame-1)"');
  });

  it("keeps words as text, escaped, broken into the lines the canvas draws", () => {
    expect(svg).toContain(">Giọng &lt;đọc&gt;</tspan>");
    expect(svg).toContain(">&amp; &quot;kể&quot;</tspan>");
    expect(svg).not.toContain("<đọc>");
    expect(svg).toContain('text-anchor="middle"');
    expect(svg).toContain(">Tiếp tục</tspan>");
  });

  it("leaves out control characters its text still carries, which the node refuses", () => {
    // The design itself turns them into spaces; this is the writer's own guard for text that reached it another way.
    const pasted = drawing();
    const text = pasted[0]!.layers.find((layer) => layer.type === "text")!;
    text.text = "một\u001b\u0007\u007f\u009b\uffffhai";
    const out = framesToSvg(pasted, boundsOf(pasted), context);
    expect(out).toContain(">mộthai</tspan>");
    expect(isStaticSvg(out)).toBe(true);
    expect(isStaticSvg(svg)).toBe(true);
  });

  it("lays frames side by side as they are on the page", () => {
    const second = addFrame(addFrame(emptyDoc(), "p0", { name: "A", w: 100, h: 100 })!.doc, "p0", { name: "B", w: 100, h: 100 })!.doc.pages[0]!.frames;
    const both = framesToSvg(second, boundsOf(second), context);
    expect(both).toContain('id="frame-2"');
    const bounds = boundsOf(second);
    expect(both).toContain(`width="${String(bounds.w)}" height="${String(bounds.h)}"`);
  });
});
