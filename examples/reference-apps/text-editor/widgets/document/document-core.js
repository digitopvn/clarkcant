/*
 * The document editor's rules, without a DOM.
 *
 * The text lives in files the editor writes, one per version. Widget state holds the versions' references, the comments
 * and the one change of Clark's that waits for Keep or Undo, inside the host's 16 KiB.
 *
 * A comment is a note about a passage. It is shown, and Clark may read it as data, but nothing in this file or the frame
 * ever acts on a comment's words: every change to the text comes from the person's own press or from an action the host
 * checked and asked this frame to perform.
 */

import { hashText, outlineOf, parseBlocks, plainBlock, serializeBlocks } from "./blocks.js";

export const DOC_LIMITS = Object.freeze({
  /** The largest document, in bytes, opened or written. */
  bytes: 1_048_576,
  chunk: 262_144,
  /** Versions kept; the older files are given back. */
  revisions: 8,
  comments: 40,
  commentChars: 500,
  quoteChars: 120,
  /** State stays under the host's 16 KiB with room for one more entry. */
  stateBytes: 14_000,
  /** Block hashes remembered for one change of Clark's. */
  changeBlocks: 60,
  /** One semantic string, and how many of them carry the current passage. */
  excerptChars: 200,
  excerptParts: 5,
});

const encoder = new globalThis.TextEncoder();
const bytesOf = (value) => encoder.encode(JSON.stringify(value)).byteLength;
const isRef = (ref) => typeof ref === "object" && ref !== null && ref.v === 1 && typeof ref.artifactId === "string";

/** The saved state, read defensively: anything unusable is left out. */
export function readDocumentState(value) {
  const state = typeof value === "object" && value !== null ? value : {};
  const revisions = Array.isArray(state.revisions)
    ? state.revisions.filter((entry) => entry && Number.isInteger(entry.n) && isRef(entry.ref)).slice(-DOC_LIMITS.revisions)
    : [];
  const comments = Array.isArray(state.comments)
    ? state.comments.filter((entry) => entry && typeof entry.id === "string" && typeof entry.text === "string").slice(0, DOC_LIMITS.comments)
    : [];
  const pending = state.pending && Array.isArray(state.pending.hashes) && Number.isInteger(state.pending.from) ? state.pending : null;
  return { name: typeof state.name === "string" ? state.name : "", revisions, comments, pending };
}

export const headOf = (revisions) => revisions[revisions.length - 1];

/**
 * The versions with one more, and the files that fell off the end. A version Clark's waiting change is compared with is
 * kept past the bound, so Undo can still read it.
 */
export function addRevision(revisions, entry, pendingFrom) {
  const all = [...revisions, entry];
  const dropped = [];
  while (all.length > DOC_LIMITS.revisions) {
    const at = all.findIndex((candidate) => candidate.n !== pendingFrom);
    dropped.push(all.splice(at, 1)[0]);
  }
  return { revisions: all, dropped };
}

export const nextNumber = (revisions) => (headOf(revisions)?.n ?? 0) + 1;

/* -------------------------------------------------------------- anchors */

/** Where a comment points: the passage's words and identity, and where it was. */
export function anchorFor(blocks, index) {
  const entry = blocks[index];
  if (entry === undefined) return { at: 0, hash: "", quote: "" };
  return { at: index, hash: hashText(entry.source), quote: Array.from(plainBlock(entry)).slice(0, DOC_LIMITS.quoteChars).join("") };
}

const nearest = (indexes, at) => indexes.reduce((best, index) => (Math.abs(index - at) < Math.abs(best - at) ? index : best));

/**
 * The block a comment is about in the text as it is now. The same block is found wherever it moved, and so is a block
 * that still holds the quoted words; otherwise the anchor is stale, and `index` is only where the passage used to be.
 */
export function resolveAnchor(blocks, anchor) {
  const same = blocks.flatMap((entry, index) => (hashText(entry.source) === anchor.hash ? [index] : []));
  if (same.length > 0) return { index: nearest(same, anchor.at), stale: false };
  const quote = String(anchor.quote ?? "");
  if (quote.length >= 12) {
    const quoting = blocks.flatMap((entry, index) => (plainBlock(entry).includes(quote) ? [index] : []));
    if (quoting.length > 0) return { index: nearest(quoting, anchor.at), stale: false };
  }
  return { index: Math.max(0, Math.min(anchor.at, blocks.length - 1)), stale: true };
}

/** The comments with one more, or why it cannot be kept. */
export function addComment(state, blocks, { id, index, text, by, time }) {
  const words = String(text ?? "").trim().slice(0, DOC_LIMITS.commentChars);
  if (words === "") return { ok: false, reason: "empty" };
  if (blocks[index] === undefined) return { ok: false, reason: "block" };
  if (state.comments.length >= DOC_LIMITS.comments) return { ok: false, reason: "full" };
  const comments = [...state.comments, { id, by, time, text: words, done: false, replies: [], ...anchorFor(blocks, index) }];
  return bytesOf({ ...state, comments }) > DOC_LIMITS.stateBytes ? { ok: false, reason: "full" } : { ok: true, comments };
}

export function addReply(state, commentId, { text, by, time }) {
  const words = String(text ?? "").trim().slice(0, DOC_LIMITS.commentChars);
  if (words === "") return { ok: false, reason: "empty" };
  if (!state.comments.some((entry) => entry.id === commentId)) return { ok: false, reason: "comment" };
  const comments = state.comments.map((entry) =>
    entry.id === commentId ? { ...entry, done: false, replies: [...(entry.replies ?? []), { by, time, text: words }] } : entry,
  );
  return bytesOf({ ...state, comments }) > DOC_LIMITS.stateBytes ? { ok: false, reason: "full" } : { ok: true, comments };
}

/* --------------------------------------------------------- Clark's change */

/** Which block a request names (`b3`) and still means: the block at that place if its text is unchanged, else the one that is. */
export function findBlock(blocks, id, hash) {
  const match = /^b([1-9]\d{0,3})$/u.exec(String(id ?? ""));
  if (match === null) return -1;
  const at = Number(match[1]) - 1;
  if (blocks[at] !== undefined && hashText(blocks[at].source) === hash) return at;
  const moved = blocks.flatMap((entry, index) => (hashText(entry.source) === hash ? [index] : []));
  return moved.length === 1 ? moved[0] : -1;
}

/** Replace `count` blocks at `index` with the blocks of `markdown`, and what is needed to show and undo it. */
export function changeBlocks(blocks, index, count, markdown, fromRevision) {
  const added = parseBlocks(markdown);
  const next = [...blocks.slice(0, index), ...added, ...blocks.slice(index + count)];
  return {
    blocks: next,
    pending: { from: fromRevision, index, removed: count, hashes: added.slice(0, DOC_LIMITS.changeBlocks).map((entry) => hashText(entry.source)), added: added.length },
  };
}

/** Where the blocks Clark wrote are now, or -1 when they are no longer there as written. */
export function locateChange(blocks, pending) {
  const { hashes } = pending;
  if (hashes.length === 0) return -1;
  const matches = (start) => hashes.every((hash, offset) => blocks[start + offset] !== undefined && hashText(blocks[start + offset].source) === hash);
  const starts = blocks.flatMap((_, index) => (matches(index) ? [index] : []));
  return starts.length === 0 ? -1 : nearest(starts, pending.index);
}

/** The text with Clark's change taken back, given the version it was made from; `undefined` when it was edited since. */
export function undoChange(blocks, before, pending) {
  const at = locateChange(blocks, pending);
  if (at === -1) return undefined;
  const restored = before.slice(pending.index, pending.index + pending.removed);
  return [...blocks.slice(0, at), ...restored, ...blocks.slice(at + pending.added)];
}

/* -------------------------------------------------------------- reading */

export function plainDocument(blocks) {
  return blocks.length === 0 ? "" : `${blocks.map(plainBlock).filter(Boolean).join("\n\n")}\n`;
}

const clip = (text, limit) => {
  const points = Array.from(text);
  return points.length <= limit ? text : `${points.slice(0, limit - 1).join("")}…`;
};

/** A passage cut at spaces into strings the host keeps whole. */
export function excerptParts(text, size = DOC_LIMITS.excerptChars, most = DOC_LIMITS.excerptParts) {
  let rest = text.replace(/\s+/gu, " ").trim();
  const parts = [];
  while (rest !== "" && parts.length < most) {
    let cut = rest.length;
    if (rest.length > size) {
      const space = rest.lastIndexOf(" ", size);
      cut = space > size / 2 ? space : size;
    }
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return { parts, complete: rest === "" };
}

/**
 * What Clark reads: the outline, the passage the person is on (with the identity a rewrite must name) and the open
 * comments as notes. `current` is the block's index.
 */
export function semanticDocument({ title, blocks, current, version, comments, pending, locale }) {
  const vi = locale === "vi";
  const entry = blocks[current];
  const open = comments.filter((comment) => !comment.done);
  const summary = vi
    ? `Tài liệu “${title}”, bản ${String(version)}, ${String(blocks.length)} đoạn, ${String(open.length)} bình luận đang mở.`
    : `Document “${title}”, version ${String(version)}, ${String(blocks.length)} blocks, ${String(open.length)} open comments.`;
  /** @type {Record<string, string | number | boolean | string[]>} */
  const values = { title: clip(title, DOC_LIMITS.excerptChars), version, blocks: blocks.length };
  const outline = outlineOf(blocks)
    .slice(0, 12)
    .map((heading) => clip(`b${String(heading.index + 1)} ${heading.text}`, 80));
  if (outline.length > 0) values.outline = outline;
  if (entry !== undefined) {
    values.currentBlock = `b${String(current + 1)}`;
    values.currentHash = hashText(entry.source);
    values.currentType = entry.type;
    const excerpt = excerptParts(plainBlock(entry));
    excerpt.parts.forEach((part, index) => {
      values[`text${String(index + 1)}`] = part;
    });
    if (!excerpt.complete) values.textComplete = false;
  }
  if (open.length > 0) {
    values.comments = open.slice(-8).map((comment) => {
      const { index, stale } = resolveAnchor(blocks, comment);
      return clip(`${comment.id} b${String(index + 1)}${stale ? " (stale)" : ""} ${comment.by}: ${comment.text}`, 80);
    });
  }
  if (pending !== null) values.pending = vi ? "Một thay đổi của Clark đang chờ Giữ hoặc Hoàn tác" : "A change of Clark's waits for Keep or Undo";
  return { summary: clip(summary, 300), selectedIds: entry === undefined ? [] : [`b${String(current + 1)}`], values };
}

export { parseBlocks, serializeBlocks };
