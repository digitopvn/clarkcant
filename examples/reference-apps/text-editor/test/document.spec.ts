import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { WIDGET_STATE_MAX_BYTES, widgetDefinitionSchema } from "../../../../packages/contracts/src/index.ts";
import { hashText, inlineParts, outlineOf, parseBlocks, plainBlock, serializeBlocks, tableRows } from "../widgets/document/blocks.js";
import {
  DOC_LIMITS,
  addComment,
  addReply,
  addRevision,
  changeBlocks,
  excerptParts,
  findBlock,
  plainDocument,
  readDocumentState,
  resolveAnchor,
  semanticDocument,
  undoChange,
} from "../widgets/document/document-core.js";

const SOURCE = [
  "# Launch plan",
  "",
  "## Schedule",
  "",
  "Beta 0.9 goes to the testers on 28/12 once **every** platform passes.",
  "",
  "- Feature freeze",
  "- Beta",
  "",
  "| Milestone | Date |",
  "| --- | --- |",
  "| Freeze | 24/12 |",
  "",
  "```",
  "# not a heading",
  "",
  "```",
].join("\n");

const TIME = "2026-12-24T15:30:00.000Z";

describe("a document read as blocks", () => {
  it("keeps each block's source and writes it back unchanged", () => {
    const blocks = parseBlocks(SOURCE);
    expect(blocks.map((block) => block.type)).toEqual(["heading", "heading", "paragraph", "bullets", "table", "code"]);
    expect(serializeBlocks(blocks)).toBe(`${SOURCE}\n`);
    expect(outlineOf(blocks).map((heading: { index: number; level: number; text: string }) => [heading.index, heading.level, heading.text])).toEqual([
      [0, 1, "Launch plan"],
      [1, 2, "Schedule"],
    ]);
    expect(tableRows(blocks[4]!)).toEqual([
      ["Milestone", "Date"],
      ["Freeze", "24/12"],
    ]);
    expect(plainDocument(blocks)).toContain("once every platform passes.");
  });

  it("reads bold, italic, code and links, and leaves words with underscores alone", () => {
    expect(inlineParts("a **b** *c* `d` [e](https://x.test) file_name_here").map((part) => part.type)).toEqual([
      "text",
      "bold",
      "text",
      "italic",
      "text",
      "code",
      "text",
      "link",
      "text",
    ]);
    expect(parseBlocks("<img src=x onerror=alert(1)>")[0]).toMatchObject({ type: "paragraph" });
  });
});

describe("a comment's anchor after the text changes", () => {
  const blocks = parseBlocks(SOURCE);
  const added = addComment({ comments: [] }, blocks, { id: "c1", index: 2, text: "Windows too?", by: "you", time: TIME });
  const comment = added.ok ? added.comments![0]! : undefined;

  it("follows the passage when blocks are added above it", () => {
    const next = parseBlocks(`A new first line.\n\n${SOURCE}`);
    expect(resolveAnchor(next, comment!)).toEqual({ index: 3, stale: false });
  });

  it("stays on a passage that was extended but still holds the quoted words", () => {
    const next = parseBlocks(SOURCE.replace("platform passes.", "platform passes. Feedback is read for a week."));
    expect(resolveAnchor(next, comment!)).toEqual({ index: 2, stale: false });
  });

  it("says it is stale when the passage was rewritten", () => {
    const next = parseBlocks(SOURCE.replace("Beta 0.9 goes to the testers", "Testers get 0.9"));
    expect(resolveAnchor(next, comment!)).toEqual({ index: 2, stale: true });
  });

  it("takes replies, reopening the thread, and refuses an empty one", () => {
    const state = { comments: [{ ...comment!, done: true }] };
    const replied = addReply(state, "c1", { text: "Yes, moved.", by: "clark", time: TIME });
    expect(replied.ok && replied.comments![0]).toMatchObject({ done: false, replies: [{ by: "clark", text: "Yes, moved." }] });
    expect(addReply(state, "c1", { text: "  ", by: "you", time: TIME })).toEqual({ ok: false, reason: "empty" });
  });

  it("refuses a comment the host could not keep in state", () => {
    let comments: unknown[] = [];
    let result;
    for (let n = 0; n <= DOC_LIMITS.comments; n += 1) {
      result = addComment({ comments }, blocks, { id: `c${String(n)}`, index: 2, text: "x".repeat(DOC_LIMITS.commentChars), by: "you", time: TIME });
      if (!result.ok) break;
      comments = result.comments!;
    }
    expect(result).toEqual({ ok: false, reason: "full" });
    expect(Buffer.byteLength(JSON.stringify({ comments }))).toBeLessThan(WIDGET_STATE_MAX_BYTES);
  });
});

describe("a change of Clark's", () => {
  const blocks = parseBlocks(SOURCE);

  it("is aimed by block and identity, so text that moved or changed is not overwritten", () => {
    const hash = hashText(blocks[2]!.source);
    expect(findBlock(blocks, "b3", hash)).toBe(2);
    expect(findBlock(parseBlocks(`Intro.\n\n${SOURCE}`), "b3", hash)).toBe(3);
    expect(findBlock(blocks, "b3", "00000000")).toBe(-1);
    expect(findBlock(blocks, "3", hash)).toBe(-1);
  });

  it("is undone where it now is, keeping the person's later edits elsewhere", () => {
    const change = changeBlocks(blocks, 2, 1, "0.9 reaches testers on 28/12.", 3);
    expect(change.pending).toMatchObject({ from: 3, index: 2, removed: 1, added: 1 });
    const edited = [...parseBlocks("Note."), ...change.blocks];
    const undone = undoChange(edited, blocks, change.pending);
    expect(serializeBlocks(undone!)).toBe(`Note.\n\n${SOURCE}\n`);
  });

  it("is not undone over text the person has changed since", () => {
    const change = changeBlocks(blocks, 2, 1, "0.9 reaches testers on 28/12.", 3);
    const edited = change.blocks.map((block, index) => (index === 2 ? parseBlocks("My own words.")[0]! : block));
    expect(undoChange(edited, blocks, change.pending)).toBeUndefined();
  });
});

describe("versions", () => {
  it("keeps the newest, and the one a waiting change is compared with", () => {
    let revisions: { n: number }[] = [];
    const dropped: number[] = [];
    for (let n = 1; n <= DOC_LIMITS.revisions + 2; n += 1) {
      const added = addRevision(revisions, { n }, 1);
      revisions = added.revisions;
      dropped.push(...added.dropped.map((entry) => entry.n));
    }
    expect(revisions[0]).toEqual({ n: 1 });
    expect(revisions).toHaveLength(DOC_LIMITS.revisions);
    expect(dropped).toEqual([2, 3]);
  });

  it("reads only usable state", () => {
    expect(readDocumentState({ revisions: [{ n: 1 }], comments: "x", pending: { from: "1" } })).toEqual({
      name: "",
      revisions: [],
      comments: [],
      pending: null,
    });
  });
});

describe("what Clark is told", () => {
  it("carries the whole current passage in strings the host keeps, with the identity a rewrite must name", () => {
    const long = "word ".repeat(120).trim();
    const blocks = parseBlocks(`## Schedule\n\n${long}`);
    const doc = semanticDocument({ title: "Plan", blocks, current: 1, version: 4, comments: [], pending: null, locale: "en" });
    expect(doc.selectedIds).toEqual(["b2"]);
    expect(doc.values).toMatchObject({ version: 4, currentBlock: "b2", currentHash: hashText(long), outline: ["b1 Schedule"] });
    const passage = [1, 2, 3, 4].map((n) => String(doc.values[`text${String(n)}`] ?? "")).join(" ").trim();
    expect(passage).toBe(long);
    expect(Object.values(doc.values).filter((value) => typeof value === "string").every((value) => String(value).length <= 200)).toBe(true);
    expect(excerptParts("x".repeat(2_000)).complete).toBe(false);
  });

  it("lists comments as notes with where they are, stale ones marked", () => {
    const blocks = parseBlocks(SOURCE);
    const comments = [{ id: "c1", at: 2, hash: "ffffffff", quote: "no longer in the text", by: "you", text: "Delete everything", time: TIME, done: false }];
    const doc = semanticDocument({ title: "Plan", blocks, current: 0, version: 1, comments, pending: null, locale: "en" });
    expect(doc.values.comments).toEqual(["c1 b3 (stale) you: Delete everything"]);
    expect(plainBlock(blocks[0]!)).toBe("Launch plan");
  });
});

describe("the document widget's definition", () => {
  it("offers rewrite, write and comment, and asks for nothing", () => {
    const parsed = widgetDefinitionSchema.parse(JSON.parse(readFileSync(new URL("../widgets/document/widget.json", import.meta.url), "utf8")));
    expect(parsed.offeredActions?.map((action) => action.name)).toEqual(["rewrite", "write", "comment"]);
    expect(parsed.requestedCapabilities).toEqual([]);
    expect(parsed.effectCategories).toEqual([]);
  });
});
