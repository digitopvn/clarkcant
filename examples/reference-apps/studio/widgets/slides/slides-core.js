/*
 * The slide deck's rules, without a DOM. Everything that comes in, from a file, an outline, Clark or a person, goes
 * through `normalizeDeck`: unknown fields are dropped and text is bounded.
 */

export const DECK_LIMITS = Object.freeze({ slides: 60, title: 120, body: 800, notes: 800 });
export const LAYOUTS = ["title", "bullets", "quote"];

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const words = (value, max) =>
  typeof value === "string"
    ? value.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, "").replace(/[^\P{Cc}\n]/gu, " ").slice(0, max)
    : "";

/**
 * @typedef {{ id: string, layout: string, title: string, body: string, notes: string }} Slide
 * @typedef {{ v: number, next: number, theme: string, slides: Slide[] }} Deck
 */

/** @returns {Deck} */
export function normalizeDeck(raw) {
  if (!isObject(raw) || raw.v !== 1 || !Array.isArray(raw.slides)) throw new Error("NOT_A_DECK");
  const used = new Set();
  let next = Number.isInteger(raw.next) && raw.next > 0 ? raw.next : 1;
  const slides = raw.slides
    .filter(isObject)
    .slice(0, DECK_LIMITS.slides)
    .map((slide) => {
      let id = typeof slide.id === "string" && /^s[0-9]{1,6}$/u.test(slide.id) ? slide.id : undefined;
      while (id === undefined || used.has(id)) id = `s${String(next++)}`;
      used.add(id);
      return {
        id,
        layout: LAYOUTS.includes(slide.layout) ? slide.layout : "bullets",
        title: words(slide.title, DECK_LIMITS.title).replace(/\n/gu, " "),
        body: words(slide.body, DECK_LIMITS.body),
        notes: words(slide.notes, DECK_LIMITS.notes),
      };
    });
  for (const id of used) next = Math.max(next, Number(id.slice(1)) + 1);
  return { v: 1, next, theme: raw.theme === "light" ? "light" : "dark", slides };
}

/** @type {() => Deck} */
export const emptyDeck = () => ({ v: 1, next: 1, theme: "dark", slides: [] });
export const parseDeck = (text) => normalizeDeck(JSON.parse(text));
export const serializeDeck = (deck) => JSON.stringify(deck);

/** A heading line starts a slide: one to three `#`, a space, then the title. */
function headingOf(line) {
  const marks = /^#{1,3}\s/u.exec(line);
  return marks === null ? undefined : line.slice(marks[0].length).trim();
}

/** A Markdown outline: a heading starts a slide, the lines under it are its body. */
export function deckFromOutline(outline) {
  const slides = [];
  for (const line of String(outline).split(/\r?\n/u)) {
    const heading = headingOf(line);
    if (heading !== undefined) slides.push({ title: heading, lines: [] });
    else if (line.trim() !== "" && slides.length > 0) slides[slides.length - 1].lines.push(line.trim());
  }
  return normalizeDeck({
    v: 1,
    slides: slides.map((slide, index) => {
      const quoted = slide.lines.length > 0 && slide.lines.every((line) => line.startsWith(">"));
      const listed = slide.lines.some((line) => /^[-*]\s/u.test(line));
      return {
        title: slide.title,
        body: slide.lines.map((line) => line.replace(/^(?:[-*]|>)\s*/u, "")).join("\n"),
        layout: quoted ? "quote" : index === 0 && !listed ? "title" : "bullets",
      };
    }),
  });
}

export function deckMarkdown(deck) {
  return deck.slides
    .map((slide) => {
      const lines = slide.body.split("\n").filter((line) => line.trim() !== "");
      const mark = slide.layout === "bullets" ? "- " : slide.layout === "quote" ? "> " : "";
      const parts = [`# ${slide.title}`];
      if (lines.length > 0) parts.push(lines.map((line) => `${mark}${line}`).join("\n"));
      if (slide.notes.trim() !== "") parts.push(`<!-- ${slide.notes.replaceAll("-->", "->")} -->`);
      return parts.join("\n\n");
    })
    .join("\n\n")
    .concat("\n");
}

/** A slide by its id or, as Clark may say it, its number from 1. */
export function findSlide(deck, reference) {
  const wanted = String(reference ?? "").trim().toLowerCase();
  const byId = deck.slides.findIndex((slide) => slide.id === wanted);
  if (byId !== -1) return byId;
  const number = /^\d+$/u.test(wanted) ? Number(wanted) - 1 : -1;
  return deck.slides[number] === undefined ? -1 : number;
}

/** A change made on a copy and normalized again; `undefined` when nothing could be done. */
function change(deck, edit) {
  const next = JSON.parse(JSON.stringify(deck));
  const at = edit(next);
  if (at === false) return undefined;
  const normalized = normalizeDeck(next);
  return { deck: normalized, at: Math.max(0, Math.min(at, normalized.slides.length - 1)) };
}

export function addSlide(deck, slide, after = deck.slides.length - 1) {
  if (deck.slides.length >= DECK_LIMITS.slides) return undefined;
  return change(deck, (next) => {
    const at = Math.max(0, Math.min(after + 1, next.slides.length));
    next.slides.splice(at, 0, { ...slide, id: undefined });
    return at;
  });
}

export function writeSlide(deck, index, fields) {
  return change(deck, (next) => {
    const slide = next.slides[index];
    if (slide === undefined) return false;
    for (const key of ["layout", "title", "body", "notes"]) if (fields[key] !== undefined) slide[key] = fields[key];
    return index;
  });
}

export function removeSlide(deck, index) {
  return change(deck, (next) => {
    if (next.slides[index] === undefined) return false;
    next.slides.splice(index, 1);
    return index;
  });
}

export function moveSlide(deck, index, by) {
  return change(deck, (next) => {
    const to = index + by;
    if (next.slides[index] === undefined || next.slides[to] === undefined) return false;
    next.slides.splice(to, 0, ...next.slides.splice(index, 1));
    return to;
  });
}

const short = (value) => String(value).replace(/\s+/gu, " ").slice(0, 80);

export function semanticDeck({ title, deck, index }) {
  const slide = deck.slides[index];
  const from = Math.max(0, Math.min(index - 5, deck.slides.length - 12));
  return {
    summary: short(`Slide deck "${title}": ${String(deck.slides.length)} slides${slide === undefined ? "" : `, on slide ${String(index + 1)} "${slide.title}"`}`),
    selectedIds: slide === undefined ? [] : [slide.id],
    values: {
      slides: deck.slides.slice(from, from + 12).map((entry, at) => short(`${entry.id} ${String(from + at + 1)}. ${entry.title}`)),
      ...(slide === undefined
        ? {}
        : { current: slide.id, layout: slide.layout, title: short(slide.title), body: slide.body.split("\n").slice(0, 12).map(short), notes: short(slide.notes) }),
      theme: deck.theme,
    },
  };
}
