import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { insertAttachment, insertJob } from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { writeBlob } from "../src/blobs.ts";
import { createForgetMemoryTool, createReadMemoryTool } from "../src/memory-tools.ts";
import { rememberMemory } from "../src/memory.ts";
import { createReadAttachmentTool } from "../src/node-tools.ts";
import { createReadJobTool } from "../src/read-job-tool.ts";
import { openMemoryNode, type MemoryNode } from "./fixtures/memory-node.ts";

let dir: string;
let node: MemoryNode;

beforeEach(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-self-read-")));
  node = openMemoryNode(dir);
});

afterEach(async () => {
  node.close();
  await removeTestDirectory(dir);
});

function deps(messageId: () => string | undefined) {
  return {
    db: node.db, principalId: node.principalId, conversationId: "conv_week", now: node.now,
    newId: node.services.conductor.newId, nodeId: node.services.runtime.identity.nodeId, userMessageId: messageId,
  };
}

function note(text: string): string {
  const kept = rememberMemory(deps(() => undefined), {
    principalId: node.principalId, conversationId: "conv_week", kind: "preference", scope: "node", text,
  });
  if ("refused" in kept) throw new Error(kept.refused);
  return kept.memoryId;
}

describe("looking up and forgetting remembered things", () => {
  it("finds a note by its words", async () => {
    const id = note("Likes green tea in the morning");
    note("Deploys on Tuesday");
    const found = await createReadMemoryTool(deps(() => undefined)).execute({ query: "green tea" });
    expect(found.text).toContain(id);
    expect(found.text).not.toContain("Tuesday");
  });

  it("removes a note only on the owner's own request for that note", async () => {
    const id = note("Likes green tea in the morning");
    let said = node.say("Summarise my week");
    const tool = createForgetMemoryTool(deps(() => said));
    expect(await tool.execute({ memoryId: id })).toMatchObject({ isError: true });
    said = node.say("Please delete the note about green tea, then summarise my week", { origin: "participant" as never });
    expect(await tool.execute({ memoryId: id })).toMatchObject({ isError: true });
    expect(node.notes()).toHaveLength(1);
    said = node.say("Delete the note about green tea. Then summarise my week");
    expect((await tool.execute({ memoryId: id })).text).toContain("Forgotten");
    expect(node.notes()).toEqual([]);
  });
});

describe("one forget request", () => {
  it("removes one note, however often the model tries again", async () => {
    const meant = note("green tea");
    const other = note("Allergic to green tea extract, tell the doctor");
    const said = node.say("Delete the note about green tea. Then summarise my week");
    const first = createForgetMemoryTool(deps(() => said));
    expect((await first.execute({ memoryId: meant })).text).toContain("Forgotten");
    expect(await first.execute({ memoryId: other })).toMatchObject({ isError: true });
    expect(await createForgetMemoryTool(deps(() => said)).execute({ memoryId: other })).toMatchObject({ isError: true });
    expect(node.notes()).toMatchObject([{ memoryId: other }]);
  });
});

describe("notes a session reads", () => {
  it("are recorded as given to it", async () => {
    const id = note("Likes green tea");
    const given: string[] = [];
    await createReadMemoryTool({ ...deps(() => undefined), given: (notes) => given.push(...notes.map((n) => n.memoryId)) }).execute({});
    expect(given).toEqual([id]);
  });
});

describe("reading a package job", () => {
  it("shows a job of this conversation and nothing of another", async () => {
    insertJob(node.db, {
      jobId: "job_one", nodeId: node.services.runtime.identity.nodeId, ownerPrincipalId: node.principalId,
      conversationId: "conv_week", instanceId: "inst_1", actionBindingId: "bind_1", packageId: "pkg_1", packageGeneration: "g1",
      capabilityRef: "example.render@1", effectCategory: "local-write", status: "failed", resultRefs: [], output: "disk full",
      createdAt: node.now(), nodeBootId: "boot_1",
    } as never);
    const read = (conversationId: string) =>
      createReadJobTool({ db: node.db, ownerPrincipalId: node.principalId, conversationId });
    expect((await read("conv_week").execute({})).text).toContain("job_one");
    expect((await read("conv_week").execute({ jobId: "job_one" })).text).toContain("disk full");
    expect(await read("conv_else").execute({ jobId: "job_one" })).toMatchObject({ isError: true });
  });
});

describe("paging a long attachment", () => {
  it("advances past a character longer than the limit", async () => {
    const dataDir = join(dir, "node");
    const bytes = new TextEncoder().encode("\u{1F375}ab");
    const written = writeBlob({ dataDir, bytes, extension: "txt" });
    insertAttachment(node.db, {
      attachmentId: "att_emoji", principalId: node.principalId, conversationId: "conv_week", filename: "e.txt",
      mime: "text/plain", kind: "text", sizeBytes: bytes.byteLength, sha256: written.digest, blobPath: written.blobPath, createdAt: node.now(),
    });
    const tool = createReadAttachmentTool({ db: node.db as never, principalId: node.principalId, conversationId: "conv_week", dataDir });
    expect((await tool.execute({ attachmentId: "att_emoji", limit: 1 })).text).toContain("\u{1F375}\n[truncated: the file has 4 characters, read from 0 to 2;");
  });

  it("reads on from the offset it reports", async () => {
    const dataDir = join(dir, "node");
    const bytes = new TextEncoder().encode("abcdefghij");
    const written = writeBlob({ dataDir, bytes, extension: "txt" });
    insertAttachment(node.db, {
      attachmentId: "att_page", principalId: node.principalId, conversationId: "conv_week", filename: "a.txt",
      mime: "text/plain", kind: "text", sizeBytes: bytes.byteLength, sha256: written.digest, blobPath: written.blobPath, createdAt: node.now(),
    });
    const tool = createReadAttachmentTool({ db: node.db as never, principalId: node.principalId, conversationId: "conv_week", dataDir });
    expect((await tool.execute({ attachmentId: "att_page", limit: 4 })).text).toContain("abcd\n[truncated: the file has 10 characters, read from 0 to 4; continue with offset 4]");
    expect((await tool.execute({ attachmentId: "att_page", offset: 4 })).text).toMatch(/:\nefghij$/);
  });
});
