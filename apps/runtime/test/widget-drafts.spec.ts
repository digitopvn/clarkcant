import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type Instant, MACHINE_SURFACE_HEADER } from "@clarkcant/contracts";
import { getActionBinding, getInstance, handleUserMessage, liveStateOf } from "@clarkcant/core";

import { handleRequest, type GatewayDeps, type GatewayResponse } from "../src/gateway.ts";
import { appendHostReply } from "../src/routes/conversations.ts";
import { bootNodeServices, buildTimeline, type NodeServices } from "../src/services.ts";
import { conversationUiContext } from "../src/widget-semantic.ts";
import { buildViewCatalog } from "../src/view-catalog.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * A note can be placed, and what a person has typed into a note or a form is kept by the node until they save it,
 * send it or discard it, so a reload or a restart brings it back.
 */

const AT = "2026-10-03T05:00:00.000Z" as Instant;
const CONVERSATION = "conv_widget_drafts";

let dir: string;
let services: NodeServices;
let deps: GatewayDeps;
let counter = 0;

function boot(): void {
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  deps = { services, now: () => AT };
}

async function place(definitionId: string, props: Record<string, unknown>): Promise<string> {
  const view = buildViewCatalog(services.conductor, undefined, () => ({
    db: services.runtime.db,
    nodeId: services.runtime.identity.nodeId,
    serviceHost: services.serviceHost,
    now: () => AT,
    newId: services.conductor.newId,
  })).find((candidate) => candidate.id === definitionId);
  if (view === undefined) throw new Error(`${definitionId} is not registered`);
  const block = await view.build({
    props,
    caption: "",
    at: AT,
    principal: { principalId: services.runtime.identity.ownerPrincipalId as never, kind: "user", nodeId: services.runtime.identity.nodeId as never },
    messageId: `msg_${String(++counter)}`,
    conversationId: CONVERSATION,
  });
  if (block.type !== "surface" || typeof block.snapshot.instanceId !== "string") throw new Error(`${definitionId} did not produce a live widget`);
  appendHostReply(services, { conversationId: CONVERSATION, blocks: [block], at: AT, messageId: `msg_${String(counter)}` });
  return block.snapshot.instanceId;
}

function call(
  method: string,
  instanceId: string,
  body?: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
): Promise<GatewayResponse> {
  return handleRequest(deps, {
    method,
    path: `/conversations/${CONVERSATION}/widgets/${instanceId}/draft`,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...extraHeaders },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

async function save(instanceId: string, body: string, baseRevision = 0): Promise<GatewayResponse> {
  const instance = getInstance(services.conductor, instanceId);
  const actionBindingId = instance?.actionBindingIds[0] ?? "";
  return handleRequest(deps, {
    method: "POST",
    path: `/conversations/${CONVERSATION}/widgets/${instanceId}/actions`,
    query: {},
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
    body: JSON.stringify({
      instanceId,
      actionBindingId,
      expectedRevision: instance?.revision,
      expectedBindingDigest: getActionBinding(services.conductor, actionBindingId)?.bindingDigest,
      input: { body, baseRevision },
      invocationId: `inv_${String(++counter)}`,
    }),
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-widget-drafts-"));
  boot();
  services.runtime.db
    .prepare("INSERT INTO conversations (conversation_id, title, home_node_id, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)")
    .run(CONVERSATION, services.runtime.identity.nodeId, AT, AT);
});

afterEach(async () => {
  services.runtime.close();
  await removeTestDirectory(dir);
});

describe("a placeable note", () => {
  it("is offered to Clark and is placed with the one binding its Save writes through", async () => {
    const noteId = await place("canvas.note@1", { title: "Groceries", body: "eggs" });
    const instance = getInstance(services.conductor, noteId);
    expect(instance?.definitionRef.id).toBe("canvas.note@1");
    expect(instance?.actionBindingIds).toHaveLength(1);
    const binding = getActionBinding(services.conductor, instance?.actionBindingIds[0] ?? "");
    expect(binding?.proposal).toMatchObject({ kind: "view", operation: "note.save" });
  });

  it("placed without a binding, as the quick-play sample is, is given the Save binding when the conversation is read", async () => {
    const outcome = await handleUserMessage(services.conductor, {
      conversationId: CONVERSATION as never,
      principal: { principalId: services.runtime.identity.ownerPrincipalId as never, kind: "user", nodeId: services.runtime.identity.nodeId as never },
      text: "note nhanh",
      at: AT,
      demo: true,
    });
    const ref = outcome.messages.flatMap((message) => message.blocks).find((block) => block.type === "widget-ref");
    const noteId = ref?.type === "widget-ref" ? ref.instanceId : "";
    expect(getInstance(services.conductor, noteId)?.actionBindingIds).toEqual([]);

    const timeline = buildTimeline(services, { conversationId: CONVERSATION });
    const view = timeline.instances.find((instance) => instance.instanceId === noteId);
    expect(view?.actions?.map((action) => action.viewOperation)).toEqual(["note.save"]);
    expect((await save(noteId, "kept")).status).toBe(200);
    expect(buildTimeline(services, { conversationId: CONVERSATION }).instances.find((entry) => entry.instanceId === noteId)?.state).toEqual({
      body: "kept",
      revision: 1,
    });
  });

  it("saves the body the person pressed Save on, and Clark reads what was saved, not what is still being typed", async () => {
    const noteId = await place("canvas.note@1", { title: "Groceries" });
    expect((await call("PUT", noteId, { expectedVersion: 0, draft: { body: "eggs, milk" }, baseRevision: 0 })).status).toBe(200);

    const saved = await save(noteId, "eggs, milk");
    expect(saved.status).toBe(200);
    expect(liveStateOf(services.conductor, noteId)?.body).toEqual({ body: "eggs, milk", revision: 1 });
    // The draft held exactly what was saved, so it is gone.
    expect((await call("GET", noteId)).body).toEqual({ version: 2 });

    expect((await call("PUT", noteId, { expectedVersion: 2, draft: { body: "eggs, milk, rice" }, baseRevision: 1 })).status).toBe(200);
    const doc = conversationUiContext(services.conductor, CONVERSATION).find((entry) => entry.doc.instanceId === noteId)?.doc;
    expect(JSON.stringify(doc)).toContain("eggs, milk");
    expect(JSON.stringify(doc)).not.toContain("rice");
  });

  it("refuses a Save typed over a saved version that was replaced since, and keeps both texts", async () => {
    const noteId = await place("canvas.note@1", { title: "Ideas" });
    expect((await save(noteId, "newer words from the second window", 0)).status).toBe(200);
    expect((await call("PUT", noteId, { expectedVersion: 0, draft: { body: "older words" }, baseRevision: 0 })).status).toBe(200);

    // The first window has read the newer note by now, so its instance revision is current; only its words are old.
    const refused = await save(noteId, "older words", 0);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: "NOTE_CHANGED" });
    expect(liveStateOf(services.conductor, noteId)?.body).toEqual({ body: "newer words from the second window", revision: 1 });
    expect((await call("GET", noteId)).body).toMatchObject({ draft: { body: "older words" }, baseRevision: 0 });

    // Having seen the newer note, the person may still choose their own words.
    expect((await save(noteId, "older words", 1)).status).toBe(200);
    expect(liveStateOf(services.conductor, noteId)?.body).toEqual({ body: "older words", revision: 2 });
  });

  it("keeps a draft newer than what was saved", async () => {
    const noteId = await place("canvas.note@1", { title: "Ideas" });
    await call("PUT", noteId, { expectedVersion: 0, draft: { body: "typed in another window" }, baseRevision: 0 });
    expect((await save(noteId, "what this window saved")).status).toBe(200);
    expect((await call("GET", noteId)).body).toEqual({
      version: 1,
      draft: { body: "typed in another window" },
      baseRevision: 0,
      savedAt: expect.any(String),
    });
  });

  it("refuses a body longer than the note holds", async () => {
    const noteId = await place("canvas.note@1", { title: "Ideas" });
    expect((await save(noteId, "x".repeat(4001))).status).toBe(400);
    expect((await call("PUT", noteId, { expectedVersion: 0, draft: { body: "x".repeat(4001) } })).status).toBe(400);
  });
});

describe("drafts", () => {
  it("survive a restart of the node", async () => {
    const noteId = await place("canvas.note@1", { title: "Ideas" });
    expect((await call("PUT", noteId, { expectedVersion: 0, draft: { body: "not saved yet" }, baseRevision: 0 })).body).toEqual({ version: 1 });

    services.runtime.close();
    boot();

    expect((await call("GET", noteId)).body).toEqual({ version: 1, draft: { body: "not saved yet" }, baseRevision: 0, savedAt: expect.any(String) });
  });

  it("are not overwritten by a window that has not seen the newer one", async () => {
    const noteId = await place("canvas.note@1", { title: "Ideas" });
    await call("PUT", noteId, { expectedVersion: 0, draft: { body: "first window" } });
    const second = await call("PUT", noteId, { expectedVersion: 0, draft: { body: "second window" } });
    expect(second.status).toBe(409);
    expect(second.body).toMatchObject({ code: "DRAFT_CHANGED", version: 1, draft: { body: "first window" } });
    // The same words sent again (a retry whose answer was lost) are not a conflict.
    expect((await call("PUT", noteId, { expectedVersion: 0, draft: { body: "first window" } })).status).toBe(200);
  });

  it("are discarded on request", async () => {
    const noteId = await place("canvas.note@1", { title: "Ideas" });
    await call("PUT", noteId, { expectedVersion: 0, draft: { body: "scrap this" } });
    expect((await call("PUT", noteId, { expectedVersion: 1, draft: null })).body).toEqual({ version: 2 });
    expect((await call("GET", noteId)).body).toEqual({ version: 2 });
  });

  it("keep a form's half-filled fields, including ones that do not pass yet", async () => {
    const formId = await place("canvas.form@1", {
      title: "Contact",
      fields: [
        { name: "who", label: "Who", kind: "text", required: true },
        { name: "tags", label: "Tags", kind: "multiselect", options: [{ value: "a", label: "A" }] },
      ],
      submitLabel: "Send",
      action: { kind: "agent", intent: "record the contact" },
    });
    expect((await call("PUT", formId, { expectedVersion: 0, draft: { values: { who: "", tags: ["a"] } } })).status).toBe(200);
    expect((await call("GET", formId)).body).toMatchObject({ draft: { values: { who: "", tags: ["a"] } } });
    expect((await call("PUT", formId, { expectedVersion: 1, draft: { values: { elsewhere: "x" } } })).status).toBe(400);
  });

  it("are the person's: no machine surface reads or writes them, and other widgets keep none", async () => {
    const noteId = await place("canvas.note@1", { title: "Ideas" });
    for (const method of ["GET", "PUT"]) {
      const refused = await call(method, noteId, method === "PUT" ? { expectedVersion: 0, draft: { body: "x" } } : undefined, {
        [MACHINE_SURFACE_HEADER]: "mcp",
      });
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: "PERSON_ONLY" });
    }
    const videoId = await place("canvas.video@1", { videoRef: "video-ref", alt: "A film" });
    expect((await call("PUT", videoId, { expectedVersion: 0, draft: { body: "x" } })).status).toBe(400);
    expect((await call("GET", "winst_missing")).status).toBe(404);
  });
});
