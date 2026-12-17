import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { composeLayout } from "../../runtime/src/compose-layout.ts";
import { MAX_IMAGE_BYTES as IMPORT_LIMIT } from "../../runtime/src/mini-app-data.ts";
import { createNodeServer } from "../../runtime/src/server.ts";
import { bootNodeServices } from "../../runtime/src/services.ts";
import { MAX_IMAGE_BYTES, readDetachedComposition, readDetachedImage } from "../src/detached-composition.mjs";
import { detachedBootstrap, relayBudget, RELAY_LIMITS, runRelay } from "../src/detached-window.mjs";
import { createNodeCaller } from "../src/node-call.mjs";
import { SMOKE_PNG } from "../src/smoke-node.mjs";

const current = () => true;

it("reads only the imported pictures in the detached layout through the real authenticated node", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "clarkcant-detached-"));
  const services = bootNodeServices({ dataDir, label: "detached pictures" });
  const server = createNodeServer({ services, origin: "http://127.0.0.1" });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (typeof address !== "object" || !address) throw new Error("no loopback address");
    const { identity, db } = services.runtime;
    const conversationId = "conv_pictures";
    const at = new Date().toISOString();
    db.prepare("INSERT INTO conversations (conversation_id, title, home_node_id, created_at, updated_at) VALUES (?, NULL, ?, ?, ?)")
      .run(conversationId, identity.nodeId, at, at);
    const session = { ok: true as const, baseUrl: `http://127.0.0.1:${String(address.port)}`, token: identity.localToken };
    const callNode = createNodeCaller({ readSession: () => session });
    const importPhoto = async (altText: string) => {
      const answer = await callNode("/images", { body: { dataBase64: SMOKE_PNG, mimeType: "image/png", altText } });
      if (!answer.ok || !("body" in answer)) throw new Error("could not import the photo");
      return (answer.body as { image: { imageId: string } }).image.imageId;
    };
    const first = await importPhoto("Red");
    const second = await importPhoto("Another photo");
    const last = await importPhoto("Blue");
    const outcome = composeLayout(services.compose, {
      conversationId, messageId: "msg_pictures", principalId: identity.ownerPrincipalId as never, intent: "",
      layout: { kind: "widget", widget: "canvas.gallery@1", props: {}, pictureAlts: ["Red", "Blue"] },
    });
    if (!outcome.ok) throw new Error(outcome.message);
    const { instanceId, compositionId } = outcome;
    const open = { conversationId, instanceId, bootstrap: detachedBootstrap({ instanceRef: instanceId, live: {
      kind: "composition", compositionId, conversationId, revision: 0, spec: { instanceId },
      sections: [{ slot: "pictures", definitionRef: { id: "canvas.gallery@1" }, props: { imageRefs: [second] } }],
    } }) };
    expect(open.bootstrap.live).not.toHaveProperty("conversationId");
    const paths: string[] = [];
    server.on("request", (request) => paths.push(request.url ?? ""));
    const budget = relayBudget();
    const image = (ref: string) => runRelay(budget, "image.read", callNode, (call) => readDetachedImage(open, call, current, ref));
    const read = () => runRelay(budget, "composition.read", callNode, (call) => readDetachedComposition(open, call, current));
    expect(await image(second)).toMatchObject({ ok: false });
    expect(paths).toEqual([`/conversations/${conversationId}/widgets/${instanceId}/live`]);
    const initial = await read();
    expect(initial).toMatchObject({ ok: true, live: { compositionId, spec: { instanceId }, availability: { "pictures-1": "live" } } });
    expect(initial.live).not.toHaveProperty("conversationId");
    expect(JSON.stringify(initial)).not.toContain(session.token);
    expect(open.bootstrap.live).toEqual(initial.live);
    const bytes = Uint8Array.from(Buffer.from(SMOKE_PNG, "base64"));
    const result = await image(first);
    expect(result).toEqual({ ok: true, mimeType: "image/png", bytes });
    expect(result.bytes.buffer.byteLength).toBe(bytes.byteLength);
    expect(await callNode(`/images/${first}`, { method: "DELETE" })).toMatchObject({ ok: true });
    paths.length = 0;
    expect(await image(first)).toMatchObject({ ok: false });
    expect(paths).toEqual([`/conversations/${conversationId}/widgets/${instanceId}/live`]);
    expect((await read()).live).toMatchObject({
      availability: { "pictures-1": "live" }, sections: [{ props: { alts: ["Red", "Blue"] }, rows: [{ imageId: last }] }],
    });
    expect(await image(last)).toMatchObject({ ok: true, bytes });
    expect(await callNode(`/images/${last}`, { method: "DELETE" })).toMatchObject({ ok: true });
    expect((await read()).live).toMatchObject({
      availability: { "pictures-1": "missing" }, sections: [{ props: { alts: ["Red", "Blue"] }, rows: [] }],
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    services.runtime.close();
    await removeTestDirectory(dataDir);
  }
});

const session = { ok: true as const, token: "host-only", baseUrl: "http://127.0.0.1" };
const leaf = { sectionId: "picture", slot: "image", definitionRef: { id: "canvas.image@1" }, props: { imageRef: "img_1" } };
const live = {
  kind: "composition", compositionId: "comp_1", conversationId: "conv_1", ownerSurface: "detached", readOnly: false,
  spec: { instanceId: "widget_1", compositionId: "comp_1", sections: [leaf], actions: [] },
  revision: 3, stateRevision: 2, state: {}, sections: [leaf], availability: { picture: "live" }, bindings: [],
};
const opened = () => ({ instanceId: "widget_1", conversationId: "conv_1", bootstrap: detachedBootstrap({ live }) });
const png = () => new Response(Buffer.from(SMOKE_PNG, "base64"), { headers: { "content-type": "image/png" } });

describe("a composition read and its image relay", () => {
  it("keeps host data out of both bootstrap and fresh reads while retaining the newest bindings", async () => {
    const raw = { ...live, token: session.token, gatewayUrl: session.baseUrl, privateNote: "do not copy" };
    const open = opened();
    const bindings = [{ actionBindingId: "pick", bindingDigest: "sha256:new" }];
    const fresh = await readDetachedComposition(open, async () => ({ ok: true, body: { ...raw, revision: 4, bindings } }), current);
    expect(fresh).toMatchObject({ ok: true, live: { revision: 4, bindings } });
    expect(open.bootstrap.live).toMatchObject({ revision: 4, bindings });
    const handed = JSON.stringify([detachedBootstrap({ live: raw }), fresh, open.bootstrap]);
    for (const value of [session.token, session.baseUrl, live.conversationId, raw.privateNote]) expect(handed).not.toContain(value);
  });

  it("uses the host's budgets for both reads and refuses arbitrary input and frame windows before reaching the node", async () => {
    expect(MAX_IMAGE_BYTES).toBe(IMPORT_LIMIT);
    const never = () => { throw new Error("unexpected call"); };
    for (const ref of ["", "img_x/y", "img_../", "img_a?b", "img_%2F", "art_123", "file:///x", "https://example.test", { imageRef: "img_1" }]) {
      expect(await readDetachedImage(opened(), never, current, ref)).toMatchObject({ ok: false });
    }
    const frame = { ...opened(), bootstrap: { live: { ...live, kind: "isolated-frame" } } };
    expect(await readDetachedComposition(frame, never, current)).toMatchObject({ ok: false });
    expect(await readDetachedImage(frame, never, current, "img_1")).toMatchObject({ ok: false });
    const budget = relayBudget({ now: () => 0 });
    for (const [verb, bucket] of [["composition.read", "frame.read"], ["image.read", "artifacts"]] as const) {
      for (let i = 0; i < RELAY_LIMITS[bucket].burst; i++) {
        await runRelay(budget, verb, async (_path, init) => expect(init?.timeoutMs).toBe(RELAY_LIMITS[bucket].timeoutMs), (call) => call("/"));
      }
      expect(budget.take(verb)).toMatchObject({ code: "RELAY_RATE_LIMITED" });
    }
  });

  it("refuses a stale or foreign live answer without changing the bindings or requesting image bytes", async () => {
    for (const change of [
      { kind: "isolated-frame" }, { conversationId: "conv_other" }, { ownerSurface: "pin" }, { compositionId: "other" },
      { spec: { ...live.spec, instanceId: "other" } }, { spec: { ...live.spec, compositionId: "other" } },
      { revision: 1 }, { revision: 3.5 }, { stateRevision: -1 }, { bindings: [null] }, { sections: [{}] },
    ]) {
      const open = opened();
      const call = async (path: string) => {
        expect(path).toBe("/conversations/conv_1/widgets/widget_1/live");
        return { ok: true, body: { ...live, ...change } };
      };
      expect(await readDetachedComposition(open, call, current)).toMatchObject({ ok: false });
      expect(await readDetachedImage(open, call, current, "img_1")).toMatchObject({ ok: false });
      expect(open).toEqual(opened());
    }
  });

  it("refuses hidden, unrelated and inconsistent references and a window closed during the live read", async () => {
    for (const body of [
      { ...live, availability: { picture: "denied" } },
      { ...live, spec: { ...live.spec, sections: [] } },
      { ...live, sections: [{ ...leaf, definitionRef: { id: "canvas.table@1" } }] },
      { ...live, sections: [{ ...leaf, props: { imageRefs: ["img_1"] } }] },
      live,
    ]) {
      const call = async (path: string) => {
        expect(path.endsWith("/live")).toBe(true);
        return { ok: true, body };
      };
      expect(await readDetachedImage(opened(), call, () => body !== live, "img_1")).toMatchObject({ ok: false });
    }
  });

  it("blocks redirects and caching, never returns a node error body and checks both the type and the signature", async () => {
    for (const response of [
      new Response(session.token, { status: 404 }),
      new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
      new Response("<html>not a photo</html>", { headers: { "content-type": "image/png" } }),
      new Response(Buffer.from(SMOKE_PNG, "base64"), { headers: { "content-type": "image/jpeg" } }),
      new Response(Buffer.from(SMOKE_PNG, "base64"), { headers: { "content-type": "image/png", "content-length": String(MAX_IMAGE_BYTES + 1) } }),
    ]) {
      const requests: RequestInit[] = [];
      const call = createNodeCaller({ readSession: () => session, fetch: async (url, init) => {
        requests.push(init ?? {});
        return String(url).endsWith("/live") ? Response.json(live) : response;
      } });
      const answer = await readDetachedImage(opened(), call, current, "img_1");
      expect(answer).toMatchObject({ ok: false });
      expect(JSON.stringify(answer)).not.toContain(session.token);
      expect(requests).toHaveLength(2);
      for (const request of requests) expect(request).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    }
  });

  it("discards bytes if the node session or window changes during the image read", async () => {
    for (const rotated of [true, false]) {
      let active = true;
      let token = session.token;
      const call = createNodeCaller({ readSession: () => ({ ...session, token }), fetch: async (url) => {
        if (String(url).endsWith("/live")) return Response.json(live);
        if (rotated) token = "new-session";
        else active = false;
        return png();
      } });
      expect(await readDetachedImage(opened(), call, () => active, "img_1")).toMatchObject({ ok: false });
    }
  });
});
