import { describe, expect, it } from "vitest";

import {
  addComment,
  addFrame,
  addVariant,
  drawLayers,
  emptyDoc,
  findFrame,
  normalizeDoc,
  parseDoc,
  removeItem,
  semanticCanvas,
  serializeDoc,
  updateItem,
  variantsOf,
} from "../widgets/design/design-core.js";

const withFrame = () => {
  const made = addFrame(emptyDoc("Onboarding"), "p0", {
    name: "Chọn giọng",
    layers: [{ type: "text", x: 16, y: 24, w: 300, h: 32, text: "Chọn giọng nói" }],
  });
  if (made?.id === undefined) throw new Error("no frame");
  return { doc: made.doc, frame: made.id };
};

describe("the design canvas document", () => {
  it("keeps only what it knows, so nothing from a file or from Clark reaches a style or the page as markup", () => {
    const doc = normalizeDoc({
      v: 1,
      pages: [{ id: "p0", name: "a\u202Eb", frames: [{ name: "f", fill: "red; background:url(x)", onclick: "x", layers: [{ type: "script", x: 1e9, text: "<img>" }] }] }],
      comments: [{ frame: "f404", text: "lost" }],
    });
    const frame = doc.pages[0]?.frames[0];
    expect(doc.pages[0]?.name).toBe("ab");
    expect(frame).toMatchObject({ fill: "#0b0e14", layers: [{ type: "rect", x: 4000 }] });
    expect(frame).not.toHaveProperty("onclick");
    expect(frame?.layers[0]).not.toHaveProperty("text");
    expect(doc.comments).toEqual([]);
    expect(() => normalizeDoc({ pages: [] })).toThrow();
  });

  it("round-trips through its file and places new frames beside the others", () => {
    const { doc } = withFrame();
    const second = addFrame(doc, "p0", { name: "Sẵn sàng" });
    expect(second?.doc.pages[0]?.frames.map((frame) => frame.x)).toEqual([0, 470]);
    expect(parseDoc(serializeDoc(second?.doc))).toEqual(second?.doc);
  });

  it("draws a variant beside its source, counting only the layers that have arrived", () => {
    const { doc, frame } = withFrame();
    const started = addVariant(doc, frame, { total: 3, layers: [{ type: "rect", x: 0, y: 0, w: 10, h: 10 }] });
    if (started?.id === undefined) throw new Error("no variant");
    const variant = findFrame(started.doc, started.id);
    expect(variant).toMatchObject({ variant: "B", drawing: { done: 1, total: 3 } });
    expect(variantsOf(started.doc, variant).map((entry) => entry.variant)).toEqual(["A", "B"]);
    const rest = drawLayers(started.doc, started.id, [
      { type: "text", x: 0, y: 0, w: 10, h: 10, text: "2" },
      { type: "button", x: 0, y: 0, w: 10, h: 10, text: "3" },
    ]);
    expect(findFrame(rest?.doc, started.id)).not.toHaveProperty("drawing");
    expect(drawLayers(rest?.doc, started.id, [{ type: "rect" }])).toBeUndefined();
  });

  it("changes, comments on and removes items by id, and tells Clark those ids", () => {
    const { doc, frame } = withFrame();
    const layer = findFrame(doc, "chọn giọng")?.layers[0]?.id ?? "";
    const moved = updateItem(doc, layer, { x: 40, fill: "#82F4FF" });
    const noted = addComment(moved?.doc, frame, { x: 10, y: 20, text: "Nút to hơn", by: "you" });
    const said = semanticCanvas({ title: "Onboarding", doc: noted?.doc, pageId: "p0", selection: layer });
    expect(said.values.layers).toEqual([`${layer} text "Chọn giọng nói" 40,24 300x32 #82f4ff`]);
    expect(said.values.comments?.[0]).toContain("Nút to hơn");
    expect(removeItem(noted?.doc, frame)?.doc.comments).toEqual([]);
    expect(updateItem(doc, "l999", { x: 1 })).toBeUndefined();
  });
});
