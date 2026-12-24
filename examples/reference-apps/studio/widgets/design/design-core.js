/*
 * The design canvas's rules, without a DOM: pages of frames holding simple layers, variants of a frame, and comments
 * pinned to a point on one.
 *
 * Whatever comes in, from a file, from Clark or from a person, goes through `normalizeDoc`: unknown fields are dropped,
 * numbers are bounded, colours are six-digit hex and ids are the editor's own shape, so nothing a document says can
 * reach a style or the DOM as anything but data.
 */

export const DESIGN_LIMITS = Object.freeze({ pages: 8, frames: 24, layers: 60, comments: 100, text: 500, name: 60 });

export const PALETTE = ["#0b0e14", "#1b1f2a", "#f5f4ff", "#e4dbff", "#8e6cff", "#82f4ff", "#ff7bff", "#ffd86b"];
export const LAYER_TYPES = ["rect", "ellipse", "text", "button"];
const VARIANT_NAMES = "ABCDEFGHIJKLMNOPQRSTUVWX";

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value, fallback, low, high) =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(Math.min(high, Math.max(low, value))) : fallback;
const color = (value, fallback) => (typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value) ? value.toLowerCase() : fallback);
/** One line or a few, without control characters other than line breaks and without reordering marks. */
const words = (value, max, fallback = "") => {
  if (typeof value !== "string") return fallback;
  const clean = value.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, "").replace(/[^\P{Cc}\n]/gu, " ").slice(0, max);
  return clean.trim() === "" ? fallback : clean;
};
const id = (value, prefix) => (typeof value === "string" && new RegExp(`^${prefix}[0-9]{1,6}$`, "u").test(value) ? value : undefined);
const list = (value) => (Array.isArray(value) ? value.filter(isObject) : []);

export function emptyDoc(pageName = "Page 1") {
  return { v: 1, next: 1, pages: [{ id: "p0", name: words(pageName, DESIGN_LIMITS.name, "Page 1"), frames: [] }], comments: [] };
}

function layerOf(raw, take) {
  const type = LAYER_TYPES.includes(raw.type) ? raw.type : "rect";
  const textual = type === "text" || type === "button";
  return {
    id: take(raw.id, "l"),
    type,
    x: num(raw.x, 0, -4000, 4000),
    y: num(raw.y, 0, -4000, 4000),
    w: num(raw.w, textual ? 240 : 120, 1, 4000),
    h: num(raw.h, type === "text" ? 32 : type === "button" ? 48 : 120, 1, 4000),
    fill: color(raw.fill, type === "button" ? "#e4dbff" : type === "text" ? "#f5f4ff" : "#8e6cff"),
    radius: num(raw.radius, type === "button" ? 14 : type === "rect" ? 8 : 0, 0, 2000),
    ...(textual
      ? {
          text: words(raw.text, DESIGN_LIMITS.text, type === "button" ? "Button" : "Text"),
          size: num(raw.size, type === "button" ? 16 : 18, 8, 200),
          weight: raw.weight === 700 || raw.weight === 600 ? raw.weight : 400,
          ...(type === "button" ? { color: color(raw.color, "#0b0e14") } : {}),
        }
      : {}),
  };
}

function frameOf(raw, take) {
  const drawing = isObject(raw.drawing) ? { done: num(raw.drawing.done, 0, 0, 99), total: num(raw.drawing.total, 1, 1, 99) } : undefined;
  return {
    id: take(raw.id, "f"),
    name: words(raw.name, DESIGN_LIMITS.name, "Frame"),
    x: num(raw.x, 0, -20000, 20000),
    y: num(raw.y, 0, -20000, 20000),
    w: num(raw.w, 390, 40, 4000),
    h: num(raw.h, 844, 40, 4000),
    fill: color(raw.fill, "#0b0e14"),
    layers: list(raw.layers).slice(0, DESIGN_LIMITS.layers).map((layer) => layerOf(layer, take)),
    ...(id(raw.group, "g") === undefined ? {} : { group: raw.group, variant: words(raw.variant, 2, "A") }),
    ...(drawing !== undefined && drawing.done < drawing.total ? { drawing } : {}),
  };
}

export function normalizeDoc(raw) {
  if (!isObject(raw) || raw.v !== 1) throw new Error("NOT_A_CANVAS");
  const used = new Set();
  let next = num(raw.next, 1, 1, 999999);
  // An id that is missing, malformed or already used gets a new one, so every item can be addressed.
  const take = (value, prefix) => {
    let chosen = id(value, prefix);
    while (chosen === undefined || used.has(chosen)) chosen = `${prefix}${String(next++)}`;
    used.add(chosen);
    return chosen;
  };
  const pages = list(raw.pages)
    .slice(0, DESIGN_LIMITS.pages)
    .map((page, index) => ({
      id: take(page.id, "p"),
      name: words(page.name, DESIGN_LIMITS.name, `Page ${String(index + 1)}`),
      frames: list(page.frames).slice(0, DESIGN_LIMITS.frames).map((frame) => frameOf(frame, take)),
    }));
  if (pages.length === 0) pages.push({ id: take("p0", "p"), name: "Page 1", frames: [] });
  const frameIds = new Set(pages.flatMap((page) => page.frames.map((frame) => frame.id)));
  const comments = list(raw.comments)
    .filter((comment) => frameIds.has(comment.frame))
    .slice(0, DESIGN_LIMITS.comments)
    .map((comment) => ({
      id: take(comment.id, "c"),
      frame: comment.frame,
      x: num(comment.x, 0, 0, 4000),
      y: num(comment.y, 0, 0, 4000),
      text: words(comment.text, DESIGN_LIMITS.text, "…"),
      by: comment.by === "clark" ? "clark" : "you",
      resolved: comment.resolved === true,
    }));
  // Past every id in use, so an item added later never reuses one.
  for (const taken of used) next = Math.max(next, Number(taken.slice(1)) + 1);
  return { v: 1, next, pages, comments };
}

export const parseDoc = (text) => normalizeDoc(JSON.parse(text));
export const serializeDoc = (doc) => JSON.stringify(doc);

const copy = (doc) => JSON.parse(JSON.stringify(doc));

/** A change made on a copy and normalized again, so no edit can leave the bounds. */
function change(doc, edit) {
  const next = copy(doc);
  const result = edit(next);
  return result === false ? undefined : { doc: normalizeDoc(next), id: typeof result === "string" ? result : undefined };
}

export const framesOf = (doc) => doc.pages.flatMap((page) => page.frames);
export const pageOfFrame = (doc, frameId) => doc.pages.find((page) => page.frames.some((frame) => frame.id === frameId));

/** A frame by its id or, as Clark may say it, by its name; the newest of that name. */
export function findFrame(doc, reference) {
  const wanted = String(reference ?? "").trim().toLocaleLowerCase();
  const all = framesOf(doc);
  return all.find((frame) => frame.id === wanted) ?? all.filter((frame) => frame.name.toLocaleLowerCase() === wanted).pop();
}

export function findItem(doc, itemId) {
  for (const page of doc.pages) {
    for (const frame of page.frames) {
      if (frame.id === itemId) return { page, frame };
      const layer = frame.layers.find((candidate) => candidate.id === itemId);
      if (layer !== undefined) return { page, frame, layer };
    }
  }
  return undefined;
}

export function addPage(doc, name) {
  if (doc.pages.length >= DESIGN_LIMITS.pages) return undefined;
  return change(doc, (next) => {
    const pageId = `p${String(next.next++)}`;
    next.pages.push({ id: pageId, name, frames: [] });
    return pageId;
  });
}

/** Without a place, a frame goes to the right of the page's last one, so nothing lands on top of another. */
function placeFor(page, spec) {
  if (typeof spec.x === "number" && typeof spec.y === "number") return { x: spec.x, y: spec.y };
  const right = Math.max(-80, ...page.frames.map((frame) => frame.x + frame.w));
  return { x: right + 80, y: page.frames[0]?.y ?? 0 };
}

export function addFrame(doc, pageId, spec = {}) {
  return change(doc, (next) => {
    const page = next.pages.find((candidate) => candidate.id === pageId) ?? next.pages[0];
    if (page.frames.length >= DESIGN_LIMITS.frames) return false;
    const frameId = `f${String(next.next++)}`;
    page.frames.push({ ...spec, ...placeFor(page, spec), id: frameId, layers: list(spec.layers), group: undefined });
    return frameId;
  });
}

export function addLayer(doc, frameId, spec) {
  return change(doc, (next) => {
    const frame = framesOf(next).find((candidate) => candidate.id === frameId);
    if (frame === undefined || frame.layers.length >= DESIGN_LIMITS.layers) return false;
    const layerId = `l${String(next.next++)}`;
    frame.layers.push({ ...spec, id: layerId });
    return layerId;
  });
}

const EDITABLE = ["name", "x", "y", "w", "h", "fill", "radius", "text", "size", "weight", "color"];

export function updateItem(doc, itemId, changes) {
  return change(doc, (next) => {
    const found = findItem(next, itemId);
    if (found === undefined) return false;
    const target = found.layer ?? found.frame;
    for (const key of EDITABLE) if (changes[key] !== undefined) target[key] = changes[key];
    return itemId;
  });
}

export function removeItem(doc, itemId) {
  return change(doc, (next) => {
    const found = findItem(next, itemId);
    if (found === undefined) return false;
    if (found.layer !== undefined) found.frame.layers = found.frame.layers.filter((layer) => layer.id !== itemId);
    else found.page.frames = found.page.frames.filter((frame) => frame.id !== itemId);
    return true;
  });
}

/** @type {(doc: any, frame: any) => { id: string, variant?: string }[]} */
export const variantsOf = (doc, frame) => (frame.group === undefined ? [frame] : framesOf(doc).filter((other) => other.group === frame.group));

/**
 * A variant of a frame beside it. Without `layers` it starts as a copy. With a `total` larger than what has arrived it is
 * being drawn: the count shown is the layers actually added, never a clock.
 */
export function addVariant(doc, frameId, { layers, name, fill, total } = {}) {
  return change(doc, (next) => {
    const page = pageOfFrame(next, frameId);
    const source = page?.frames.find((frame) => frame.id === frameId);
    if (source === undefined || page.frames.length >= DESIGN_LIMITS.frames) return false;
    source.group ??= `g${String(next.next++)}`;
    source.variant ??= "A";
    const taken = framesOf(next).filter((frame) => frame.group === source.group).length;
    const given = Array.isArray(layers) ? list(layers).map((layer) => ({ ...layer, id: undefined })) : source.layers.map((layer) => ({ ...layer, id: undefined }));
    const planned = typeof total === "number" && total > given.length ? Math.min(total, DESIGN_LIMITS.layers) : 0;
    const variantId = `f${String(next.next++)}`;
    page.frames.push({
      id: variantId,
      name: name ?? source.name,
      ...placeFor(page, {}),
      w: source.w,
      h: source.h,
      fill: fill ?? source.fill,
      layers: given,
      group: source.group,
      variant: VARIANT_NAMES[taken] ?? "Z",
      ...(planned > 0 ? { drawing: { done: given.length, total: planned } } : {}),
    });
    return variantId;
  });
}

/** More layers for a frame being drawn; it is finished when the planned number has arrived. */
export function drawLayers(doc, frameId, layers) {
  return change(doc, (next) => {
    const frame = framesOf(next).find((candidate) => candidate.id === frameId);
    const given = list(layers);
    if (frame?.drawing === undefined || given.length === 0 || frame.layers.length + given.length > DESIGN_LIMITS.layers) return false;
    frame.layers.push(...given.map((layer) => ({ ...layer, id: undefined })));
    frame.drawing.done += given.length;
    if (frame.drawing.done >= frame.drawing.total) delete frame.drawing;
    return frameId;
  });
}

/** Keep a half-drawn frame as it is. */
export function finishDrawing(doc, frameId) {
  return change(doc, (next) => {
    const frame = framesOf(next).find((candidate) => candidate.id === frameId);
    if (frame?.drawing === undefined) return false;
    delete frame.drawing;
    return frameId;
  });
}

export function addComment(doc, frameId, { x, y, text, by }) {
  if (words(text, DESIGN_LIMITS.text) === "" || doc.comments.length >= DESIGN_LIMITS.comments) return undefined;
  return change(doc, (next) => {
    if (!framesOf(next).some((frame) => frame.id === frameId)) return false;
    const commentId = `c${String(next.next++)}`;
    next.comments.push({ id: commentId, frame: frameId, x, y, text, by, resolved: false });
    return commentId;
  });
}

export function resolveComment(doc, commentId) {
  return change(doc, (next) => {
    const comment = next.comments.find((candidate) => candidate.id === commentId);
    if (comment === undefined) return false;
    comment.resolved = true;
    return commentId;
  });
}

/** The box around a page's frames, for fitting it in view. */
export function boundsOf(frames) {
  if (frames.length === 0) return { x: 0, y: 0, w: 390, h: 844 };
  const x = Math.min(...frames.map((frame) => frame.x));
  const y = Math.min(...frames.map((frame) => frame.y));
  return { x, y, w: Math.max(...frames.map((frame) => frame.x + frame.w)) - x, h: Math.max(...frames.map((frame) => frame.y + frame.h)) - y };
}

const short = (value) => String(value).replace(/\s+/gu, " ").slice(0, 80);
const layerLine = (layer) =>
  short(`${layer.id} ${layer.type}${layer.text === undefined ? "" : ` "${layer.text}"`} ${String(layer.x)},${String(layer.y)} ${String(layer.w)}x${String(layer.h)} ${layer.fill}`);

/** What Clark reads: the pages, the frames of the open one, and the selected frame's layers and open comments. */
export function semanticCanvas({ title, doc, pageId, selection }) {
  const page = doc.pages.find((candidate) => candidate.id === pageId) ?? doc.pages[0];
  const found = selection === undefined ? undefined : findItem(doc, selection);
  const frame = found?.frame;
  const open = doc.comments.filter((comment) => !comment.resolved);
  return {
    summary: short(`Design canvas "${title}": page ${page.name}, ${String(page.frames.length)} frames, ${String(open.length)} open comments${frame === undefined ? "" : `, selected ${found.layer?.id ?? frame.id} in ${frame.name}`}`),
    selectedIds: selection === undefined ? [] : [selection],
    values: {
      pages: doc.pages.slice(0, 8).map((candidate) => short(`${candidate.id} ${candidate.name}`)),
      frames: page.frames.slice(-12).map((entry) => short(`${entry.id} "${entry.name}"${entry.variant === undefined ? "" : ` variant ${entry.variant}`} ${String(entry.w)}x${String(entry.h)} ${entry.fill}${entry.drawing === undefined ? "" : ` drawing ${String(entry.drawing.done)}/${String(entry.drawing.total)}`}`)),
      ...(frame === undefined ? {} : { selectedFrame: frame.id, layers: frame.layers.slice(-12).map(layerLine) }),
      ...(open.length === 0 ? {} : { comments: open.slice(-12).map((comment) => short(`${comment.id} on ${comment.frame}: ${comment.text}`)) }),
    },
  };
}
