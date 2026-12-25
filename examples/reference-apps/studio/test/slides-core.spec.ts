import { describe, expect, it } from "vitest";

import { pdfOfJpegs } from "../widgets/slides/pdf.js";
import {
  DECK_LIMITS,
  addSlide,
  deckFromOutline,
  deckMarkdown,
  emptyDeck,
  findSlide,
  moveSlide,
  normalizeDeck,
  parseDeck,
  removeSlide,
  semanticDeck,
  serializeDeck,
  writeSlide,
} from "../widgets/slides/slides-core.js";

const OUTLINE = "# Orb Stage\nVoice first\n\n## Why\n- One workspace\n- Chat is optional\n\n## In their words\n> It just opens\n";

describe("the slide deck's rules", () => {
  it("makes a deck from a Markdown outline and keeps it through a save", () => {
    const deck = deckFromOutline(OUTLINE);
    expect(deck.slides.map((slide) => [slide.id, slide.layout, slide.title, slide.body])).toEqual([
      ["s1", "title", "Orb Stage", "Voice first"],
      ["s2", "bullets", "Why", "One workspace\nChat is optional"],
      ["s3", "quote", "In their words", "It just opens"],
    ]);
    expect(parseDeck(serializeDeck(deck))).toEqual(deck);
    expect(deckFromOutline(deckMarkdown(deck)).slides).toEqual(deck.slides);
  });

  it("bounds what it reads and refuses what is not a deck", () => {
    expect(() => parseDeck('{"slides":[]}')).toThrow("NOT_A_DECK");
    const deck = normalizeDeck({
      v: 1,
      theme: "neon",
      slides: [...Array.from({ length: 70 }, () => ({ id: "s1", title: `a\nb${"x".repeat(300)}`, layout: "video", url: "https://example.test" }))],
    });
    expect(deck.slides).toHaveLength(DECK_LIMITS.slides);
    expect(new Set(deck.slides.map((slide) => slide.id)).size).toBe(DECK_LIMITS.slides);
    expect(deck.theme).toBe("dark");
    expect(deck.slides[0]).toMatchObject({ layout: "bullets" });
    expect(deck.slides[0]!.title).toHaveLength(DECK_LIMITS.title);
    expect(deck.slides[0]!.title).not.toContain("\n");
    expect(Object.keys(deck.slides[0]!)).toEqual(["id", "layout", "title", "body", "notes"]);
    expect(addSlide(deck, { title: "one more" })).toBeUndefined();
  });

  it("adds, rewrites, moves and removes slides without changing the deck it was given", () => {
    const deck = deckFromOutline(OUTLINE);
    const added = addSlide(deck, { title: "Next", layout: "bullets" }, 0)!;
    expect(added.at).toBe(1);
    expect(added.deck.slides.map((slide) => slide.id)).toEqual(["s1", "s4", "s2", "s3"]);
    const written = writeSlide(added.deck, findSlide(added.deck, "s4"), { title: "Then" })!;
    expect(written.deck.slides[1]).toMatchObject({ title: "Then", layout: "bullets" });
    const moved = moveSlide(written.deck, 1, 1)!;
    expect(moved.deck.slides.map((slide) => slide.id)).toEqual(["s1", "s2", "s4", "s3"]);
    const removed = removeSlide(moved.deck, findSlide(moved.deck, "3"))!;
    expect(removed.deck.slides.map((slide) => slide.id)).toEqual(["s1", "s2", "s3"]);
    // An id is never given out twice, also after its slide is gone.
    expect(addSlide(removed.deck, { title: "Last" })!.deck.slides.at(-1)!.id).toBe("s5");
    expect(deck.slides).toHaveLength(3);
    expect(moveSlide(deck, 0, -1)).toBeUndefined();
    expect(removeSlide(deck, 9)).toBeUndefined();
    expect(findSlide(emptyDeck(), "1")).toBe(-1);
  });

  it("publishes a bounded view of the deck", () => {
    let deck = emptyDeck();
    for (let at = 0; at < 30; at += 1) deck = addSlide(deck, { title: `T${"y".repeat(200)}`, body: "line\n".repeat(40) })!.deck;
    const view = semanticDeck({ title: "Long", deck, index: 29 });
    expect(view.selectedIds).toEqual(["s30"]);
    expect(Object.keys(view.values).length).toBeLessThanOrEqual(16);
    for (const value of Object.values(view.values)) {
      for (const entry of Array.isArray(value) ? value : [value]) expect(String(entry).length).toBeLessThanOrEqual(200);
      if (Array.isArray(value)) expect(value.length).toBeLessThanOrEqual(12);
    }
  });
});

describe("the PDF of pictures", () => {
  it("has one page per picture and a table that points at every object", () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0x00, 0xff, 0xd9]);
    const bytes = pdfOfJpegs([
      { width: 1280, height: 720, jpeg },
      { width: 1280, height: 720, jpeg },
    ]);
    const text = Buffer.from(bytes).toString("latin1");
    expect(text.startsWith("%PDF-1.4\n")).toBe(true);
    expect(text.endsWith("%%EOF\n")).toBe(true);
    expect(text).toContain("/Count 2");
    expect(text.split("/Filter /DCTDecode")).toHaveLength(3);
    const table = Number(/startxref\n(\d+)/u.exec(text)![1]);
    expect(text.slice(table, table + 4)).toBe("xref");
    const offsets = [...text.slice(table).matchAll(/^(\d{10}) 00000 n $/gmu)].map((match) => Number(match[1]));
    expect(offsets.map((offset) => text.slice(offset).split("\n")[0])).toEqual(offsets.map((_, index) => `${String(index + 1)} 0 obj`));
  });
});
