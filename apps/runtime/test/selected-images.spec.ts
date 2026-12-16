import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { nowInstant, type AttachmentRef, type MessageRecord } from "@clarkcant/contracts";
import {
  appendMessage, createConversation, migrate, nextMessageSequence, openDatabase, type Database,
} from "@clarkcant/storage";
import { afterEach, beforeEach, expect } from "vitest";

import { removeTestDirectory, trackedTests } from "../../../tools/test-cleanup.ts";
import { blobsDir } from "../src/blobs.ts";
import { readSelectedImages } from "../src/selected-images.ts";
import { chunk, png, storeSelectionFile } from "./fixtures/selected-images.ts";

const { it, settled } = trackedTests(60_000);
const nodeId = "node_local";
const principalId = "prin_owner";
const conversationId = "conv_here";
const text = "Put these pictures in the README in this order.";
let db: Database;
let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "clark-selected-images-"));
  db = openDatabase({ path: ":memory:" });
  migrate(db);
  createConversation(db, { conversationId, homeNodeId: nodeId, at: nowInstant() });
});

afterEach(async () => {
  await settled();
  db.close();
  await removeTestDirectory(dataDir);
}, 60_000);

function store(id: string, bytes: Buffer, owner = principalId) {
  return storeSelectionFile({ db, dataDir, principalId: owner, conversationId }, id, bytes, id === "note" ? "txt" : "png");
}

function send(refs: AttachmentRef[], fields: Partial<MessageRecord> = {}) {
  const sequence = nextMessageSequence(db, conversationId);
  const message: MessageRecord = {
    messageId: `msg_${sequence}`, conversationId, authorNodeId: nodeId, role: "user", delivery: "accepted",
    surface: "voice", origin: "person", createdAt: nowInstant(),
    blocks: [
      { type: "text", content: text, format: "markdown", streaming: false },
      ...refs.map((attachment) => ({ type: "attachment" as const, attachment })),
    ],
    ...fields,
  };
  appendMessage(db, message, sequence);
  return { db, dataDir, nodeId, principalId, conversationId, messageId: message.messageId, signal: new AbortController().signal };
}

it("returns the exact four original voice selections in display order, despite a later message", async () => {
  const files = ["zebra", "alpha", "four", "beta"].map((name, i) => {
    const bytes = png(50 + i * 30);
    return { ref: store(name, bytes), bytes };
  });
  // The person reordered the files after uploading them.
  files.unshift(files.pop()!);
  const request = send(files.map(({ ref }) => ref));
  send([store("newer", png(255))], { surface: "composer" });
  const result = await readSelectedImages(request);
  expect(result).toEqual({ ok: true, images: files, text });
  for (const { ref, bytes } of files) expect(readFileSync(join(blobsDir(dataDir), ref.blobRef))).toEqual(bytes);
});

it("uses the exact stored request and refuses foreign senders, machine surfaces and unaccepted messages", async () => {
  const refs = [store("one", png(32))];
  const request = send(refs, { surface: "composer" });
  expect(await readSelectedImages(request)).toMatchObject({ ok: true, text });
  for (const other of [
    { ...request, principalId: "prin_other" }, { ...request, conversationId: "conv_elsewhere" },
    { ...request, nodeId: "node_elsewhere" }, { ...request, messageId: "msg_missing" },
    send(refs, { role: "assistant" }), send(refs, { authorPrincipalId: "prin_sender" }),
    send(refs, { surface: undefined }), send(refs, { origin: "mcp" }), send(refs, { delivery: "failed" }),
    send(refs, { hostWritten: { kind: "host-continuation", version: 1 } }),
  ]) expect(await readSelectedImages(other)).toMatchObject({ ok: false });
});

it("refuses the entire selection when one file is foreign, stale, repeated, missing or corrupt", async () => {
  const first = store("first", png(31));
  const second = store("second", png(53));
  for (const refs of [
    [first, store("other", png(10), "prin_other")], [first, { ...second, filename: "renamed.png" }], [first, first],
  ]) expect(await readSelectedImages(send(refs))).toMatchObject({ ok: false });
  const request = send([first, second]);
  writeFileSync(join(blobsDir(dataDir), second.blobRef), png(54));
  const corrupt = await readSelectedImages(request);
  expect(corrupt).toMatchObject({ ok: false });
  if (!corrupt.ok) expect(corrupt.reason).not.toContain(dataDir);
  db.prepare("DELETE FROM attachments WHERE attachment_id = ?").run(first.attachmentId);
  expect(await readSelectedImages(send([first]))).toEqual(corrupt);
});

it("rejects unsupported, empty and oversized sets before decoding", async () => {
  const refs = Array.from({ length: 9 }, (_, i) => store(`image_${i}`, png(i + 1)));
  const large = [store("large1", png(128, 0, 2048)), store("large2", png(129, 0, 2048))];
  for (const set of [[], refs, large, [refs[0]!, store("note", Buffer.from("notes"))]]) {
    expect(await readSelectedImages(send(set))).toMatchObject({ ok: false, reason: expect.stringContaining("8 MiB") });
  }
});

it("checks decoded pixels for blank and duplicate pictures and rejects animation and damaged PNGs", async () => {
  const bytes = png(64);
  const first = store("original", bytes);
  const twin = store("compressed", png(64, 9));
  expect(twin.sha256).not.toBe(first.sha256);
  const animation = Buffer.concat([bytes.subarray(0, 33), chunk("acTL", Buffer.alloc(8)), bytes.subarray(33)]);
  for (const refs of [
    [first, twin], [store("blank", png(0))], [store("animated", animation)], [store("truncated", bytes.subarray(0, -12))],
  ]) {
    expect(await readSelectedImages(send(refs))).toMatchObject({ ok: false, reason: expect.stringContaining("nonblank") });
  }
});

it("discards a pending selection if stopped, revoked or replaced while checking it", async () => {
  const ref = store("one", png(45));
  const request = send([ref]);
  const stop = new AbortController();
  const pending = readSelectedImages({ ...request, signal: stop.signal });
  stop.abort();
  expect(await pending).toMatchObject({ ok: false, reason: expect.stringContaining("stopped") });
  const replaced = readSelectedImages(request);
  writeFileSync(join(blobsDir(dataDir), ref.blobRef), png(46));
  expect(await replaced).toMatchObject({ ok: false });
  writeFileSync(join(blobsDir(dataDir), ref.blobRef), png(45));
  const another = send([ref]);
  const deleted = readSelectedImages(another);
  db.prepare("DELETE FROM messages WHERE message_id = ?").run(another.messageId);
  expect(await deleted).toMatchObject({ ok: false });
  const revoked = readSelectedImages(request);
  db.prepare("DELETE FROM attachments WHERE attachment_id = ?").run(ref.attachmentId);
  expect(await revoked).toMatchObject({ ok: false });
});
