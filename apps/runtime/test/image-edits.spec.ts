import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_EXECUTION_POLICY_CONFIG,
  IMAGE_EDIT_ALLOWANCE_PREFERENCE,
  type ImageEditRequest,
  type ImageEditSetup,
  type ImageEditView,
  MACHINE_SURFACE_HEADER,
  imageEditListSchema,
  imageEditSetupSchema,
  imageEditViewSchema,
  inboxResponseSchema,
  listedImageEditPrice,
  nowInstant,
} from "@clarkcant/contracts";
import { EXECUTION_POLICY_PREFERENCE_KEY, applyTaskEvent, createTask, writeRegisteredPreference } from "@clarkcant/core";
import { getEffect, getImageEdit, getSecretMetadata, getTask, insertImageEdit, readCredential, transaction } from "@clarkcant/storage";

import { attachNodeWork } from "../src/bootstrap/work-bootstrap.ts";
import { imageEditsSettled, resumeImageEditsAtStart } from "../src/application/image-edits.ts";
import { sweepUnknownEffects } from "../src/effect-notices.ts";
import { type GatewayResponse, handleRequest } from "../src/gateway.ts";
import { createBflErase } from "../src/image-edits/bfl-erase.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import { type FakeImageService, paintMarked, rgbaPng, startFakeImageService } from "../src/test-support/fake-image-service.ts";
import { jpegHead, webpHead } from "../src/test-support/photo-heads.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/**
 * Photo edits sent to an image service, over real HTTP to a stand-in on this machine.
 *
 * What is worth proving is about money and about pictures: a request is submitted once however often it is sent and
 * whenever the node stops, an answer that never came is never turned into a second submission, a result only ever
 * belongs to the exact version it was made from, and the original's bytes are the same at the end as at the start.
 */

const WIDTH = 8;
const HEIGHT = 6;
const KEY = "stand-in-key";
const REGION = { x: 2, y: 1, width: 3, height: 2 };
const BLUE = [10, 20, 200, 255];
const GREEN = [20, 180, 40, 255];

let dir: string;
let services: NodeServices;
let service: FakeImageService;
let conversationId: string;
let attachmentId: string;
let original: Buffer;

function picture(rgba: readonly number[], width = WIDTH, height = HEIGHT): Buffer {
  return rgbaPng(width, height, Uint8Array.from({ length: width * height * 4 }, (_, at) => rgba[at % 4]!));
}

const digestOf = (bytes: Uint8Array): string => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<GatewayResponse> {
  const [pathname = "", search = ""] = path.split("?");
  return await handleRequest({ services }, {
    method,
    path: pathname,
    query: Object.fromEntries(new URLSearchParams(search)),
    headers: { authorization: `Bearer ${services.runtime.identity.localToken}`, ...headers },
    body: body === undefined ? "" : JSON.stringify(body),
  });
}

function boot(): NodeServices {
  const booted = bootNodeServices({ dataDir: dir, label: "image edit test node" });
  booted.imageEditProvider = createBflErase({ standInOrigin: service.origin });
  booted.imageEditTiming = { submitMs: 2_000, lookupMs: 2_000, giveUpMs: 400, pollMs: [5, 20] };
  return booted;
}

/** Stop the node where it stands and start it again on the same data, recovering as `main.ts` does. */
async function restart(): Promise<{ asked: number; unknown: number }> {
  services.runtime.close();
  services = boot();
  attachNodeWork({ services, env: {}, envLoaded: [] }).recover();
  return resumeImageEditsAtStart(services);
}

/** Put the ledger back to what a node killed while this edit was out leaves behind: handed off, and heard nothing. */
function killedWhileOut(requestId: string): void {
  const { db } = services.runtime;
  const effect = effectOf(requestId);
  db.prepare("UPDATE effects SET state = 'submitted' WHERE effect_id = ?").run(effect.effectId);
  db.prepare("UPDATE tasks SET state = 'running' WHERE task_id = ?").run(effect.taskId);
}

async function allow(): Promise<void> {
  const { offer } = (await call("GET", "/image-edits/provider")).body as ImageEditSetup;
  expect((await call("PUT", "/image-edits/key", { provider: offer.id, value: KEY })).status).toBe(200);
  expect((await call("PUT", `/preferences/${IMAGE_EDIT_ALLOWANCE_PREFERENCE}`, { value: { provider: offer.id, boundary: offer.boundary } })).status).toBe(200);
}

function request(over: Partial<ImageEditRequest> = {}, image = picture(BLUE)): ImageEditRequest {
  const revisionId = over.source?.revisionId ?? "rev-bright";
  return {
    version: 1,
    requestId: randomUUID(),
    conversationId: conversationId as ImageEditRequest["conversationId"],
    provider: "bfl-flux-erase",
    source: {
      attachmentId: attachmentId as ImageEditRequest["source"]["attachmentId"],
      digest: digestOf(original) as ImageEditRequest["source"]["digest"],
      revisionId,
      pixelSha256: "a".repeat(64),
    },
    input: { mimeType: "image/png", digest: digestOf(image) as ImageEditRequest["input"]["digest"], contentBase64: image.toString("base64") },
    region: REGION,
    instruction: { action: "remove-object", text: "xoá thùng rác bên cạnh" },
    transformations: [{ kind: "adjust", revisionId, brightness: 10, contrast: 0 }],
    output: { width: WIDTH, height: HEIGHT, mimeType: "image/png" },
    ...over,
  };
}

async function sent(edit: ImageEditRequest): Promise<ImageEditView> {
  const response = await call("POST", "/image-edits", edit);
  expect(response.status, JSON.stringify(response.body)).toBe(202);
  return imageEditViewSchema.parse((response.body as { edit: unknown }).edit);
}

async function outcome(requestId: string): Promise<ImageEditView> {
  await imageEditsSettled(services);
  return imageEditViewSchema.parse(((await call("GET", `/image-edits/${requestId}`)).body as { edit: unknown }).edit);
}

const effectOf = (requestId: string) => getEffect(services.runtime.db, getImageEdit(services.runtime.db, requestId)!.effectId)!;

/** Grow the local history without making hundreds of additional HTTP calls. */
function addHistory(requestId: string, count: number, state: "failed" | "unknown" = "failed"): void {
  const { db } = services.runtime;
  const record = getImageEdit(db, requestId)!;
  const at = nowInstant();
  transaction(db, () => {
    for (let i = 0; i < count; i += 1) {
      insertImageEdit(db, {
        ...record, requestId: randomUUID(), effectId: randomUUID(), state, decision: "open", createdAt: at, updatedAt: at,
        document: { ...record.document, region: { ...REGION, x: 0 } },
      });
    }
  });
}

/** What the inbox tells the person, once everything that is still unknown has been swept into it. */
async function notices() {
  sweepUnknownEffects(services, nowInstant());
  return inboxResponseSchema.parse((await call("GET", "/inbox")).body).notices;
}

/** The code a refused call answered with. */
const refusal = (response: GatewayResponse): string => (response.body as { code: string }).code;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-image-edits-"));
  service = await startFakeImageService({ render: (submission) => paintMarked(submission, GREEN) });
  services = boot();
  conversationId = ((await call("POST", "/conversations", { title: "photos" })).body as { conversationId: string }).conversationId;
  original = picture([90, 90, 90, 255]);
  const stored = await call("POST", "/attachments", { conversationId, filename: "scene.png", mime: "image/png", contentBase64: original.toString("base64") });
  attachmentId = (stored.body as { attachmentRef: { attachmentId: string } }).attachmentRef.attachmentId;
});

afterEach(async () => {
  // What a test left running must end before its database closes, whichever way the stand-in was told to behave.
  service.outcome = "gone";
  await imageEditsSettled(services);
  services.runtime.close();
  await service.close();
  await removeTestDirectory(dir);
});

describe("what stands before a photo is sent", () => {
  it("says who receives it, what leaves and the listed price, and sends nothing without a key and the owner's allowance", async () => {
    const setup = imageEditSetupSchema.parse((await call("GET", "/image-edits/provider")).body);
    expect(setup).toMatchObject({ keySaved: false, allowed: false, refused: false, offer: { company: "Black Forest Labs", sends: ["edited-image", "mask"] } });
    expect(setup.offer.price).toMatchObject({ kind: "listed", currency: "USD", asOf: "2026-12-23" });

    expect(refusal(await call("POST", "/image-edits", request()))).toBe("IMAGE_EDIT_NO_KEY");
    await call("PUT", "/image-edits/key", { provider: setup.offer.id, value: KEY });
    expect(refusal(await call("POST", "/image-edits", request()))).toBe("IMAGE_EDIT_NOT_ALLOWED");
    expect(service.submissions).toHaveLength(0);
  });

  it("asks once: after the owner allows the service, further edits go without another question", async () => {
    await allow();
    for (const region of [REGION, { ...REGION, x: 0 }]) {
      const { requestId } = await sent(request({ region }));
      expect((await outcome(requestId)).state).toBe("ready");
    }
    expect(service.submissions).toHaveLength(2);
  });

  it("stops covering a service whose disclosure changed since the owner read it", async () => {
    await allow();
    const { offer, ...calls } = services.imageEditProvider!;
    services.imageEditProvider = { ...calls, offer: { ...offer, boundary: "a-later-disclosure" } };
    expect(refusal(await call("POST", "/image-edits", request()))).toBe("IMAGE_EDIT_NOT_ALLOWED");
    expect(service.submissions).toHaveLength(0);
  });

  it.each(["financial", "external-write"] as const)("sends nothing when a rule refuses %s effects", async (effectCategory) => {
    await allow();
    writeRegisteredPreference({ db: services.runtime.db, now: () => new Date().toISOString() as never }, {
      principalId: services.runtime.identity.ownerPrincipalId,
      key: EXECUTION_POLICY_PREFERENCE_KEY,
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, rules: [{ effectCategory, decision: "deny" }] },
      source: "user",
    });
    const refused = await call("POST", "/image-edits", request());
    expect([refused.status, refusal(refused)]).toEqual([403, "POLICY_REFUSED"]);
    expect((await call("GET", "/image-edits/provider")).body).toMatchObject({ refused: true });
    expect(service.submissions).toHaveLength(0);
  });

  it.each(["mcp", "relay"])("refuses every write from the %s surface, so an AI client can neither send, repeat nor allow", async (surface) => {
    await allow();
    const headers = { [MACHINE_SURFACE_HEADER]: surface };
    const { requestId } = await sent(request());
    await outcome(requestId);
    for (const [method, path, body] of [
      ["POST", "/image-edits", request()],
      ["POST", `/image-edits/${requestId}/check`, {}],
      ["POST", `/image-edits/${requestId}/decision`, { decision: "adopted" }],
      ["PUT", "/image-edits/key", { provider: "bfl-flux-erase", value: "planted" }],
      ["DELETE", "/image-edits/key", undefined],
    ] as const) expect((await call(method, path, body, headers)).status, `${method} ${path}`).toBe(403);
    expect(service.submissions).toHaveLength(1);
  });

  it("keeps the key for its own adapter: a credential form can neither read, replace nor plant it", async () => {
    await allow();
    const owner = services.runtime.identity.ownerPrincipalId;
    expect(getSecretMetadata(services.runtime.db, owner, "images:edit:bfl-flux-erase")).toMatchObject({
      allowedConsumers: ["images:edit@bfl-flux-erase"], injectionPolicy: "http-header",
    });
    for (const field of [
      { name: "images:edit:bfl-flux-erase", value: "planted" },
      { name: "innocent", value: "planted", consumer: "images:edit@bfl-flux-erase" },
    ]) expect(refusal(await call("POST", "/credentials", { fields: [field] }))).toBe("IMAGE_EDIT_KEY_IN_SETTINGS");
    expect(readCredential(services.runtime.db, owner, "images:edit:bfl-flux-erase")).toBe(KEY);
    expect(JSON.stringify((await call("GET", "/image-edits/provider")).body)).not.toContain(KEY);
  });

  it("lists the price per started megapixel after the first, and none when the service lists none", () => {
    const { price } = createBflErase().offer;
    expect(listedImageEditPrice(price, 1000, 1000)).toBeCloseTo(0.03);
    expect(listedImageEditPrice(price, 2048, 1024)).toBeCloseTo(0.038);
    expect(listedImageEditPrice({ kind: "unknown" }, 1000, 1000)).toBeUndefined();
  });
});

describe("one edit", () => {
  beforeEach(allow);

  it("sends the edited version and a mask of the marked area, keeps the whole lineage and never touches the original", async () => {
    const edit = request();
    const accepted = await sent(edit);
    expect(accepted).toMatchObject({ requestId: edit.requestId, decision: "open", charge: { kind: "possible" } });
    const done = await outcome(edit.requestId);

    const [submission] = service.submissions;
    expect(submission!.image.equals(picture(BLUE))).toBe(true);
    expect(submission!.key).toBe(KEY);
    // Neither the person's words nor anything that names the conversation or the file leaves the node.
    expect(Object.keys(submission!.body).sort()).toEqual(["dilate_pixels", "image", "mask", "output_format"]);

    expect(done).toMatchObject({
      state: "ready",
      providerRequestId: submission!.id,
      charge: { kind: "reported", credits: 3, usd: 0.03 },
      inputDigest: edit.input.digest,
      region: REGION,
      transformations: edit.transformations,
      instruction: edit.instruction,
      source: { attachmentId, digest: digestOf(original), revisionId: "rev-bright", filename: "scene.png" },
    });
    const result = await call("GET", `/image-edits/${edit.requestId}/result`);
    expect(digestOf(result.binary!.bytes)).toBe(done.result!.digest);
    expect(Buffer.from(result.binary!.bytes).equals(paintMarked(submission!, GREEN))).toBe(true);

    const kept = await call("GET", `/attachments/${attachmentId}/content`);
    expect(Buffer.from(kept.binary!.bytes).equals(original)).toBe(true);
    expect(effectOf(edit.requestId)).toMatchObject({ state: "confirmed", category: "financial", submitAttempts: 1 });
    expect(getTask(services.runtime.db, effectOf(edit.requestId).taskId)?.state).toBe("succeeded");
  });

  it("answers a repeated request with what became of it instead of sending it again", async () => {
    const edit = request();
    await sent(edit);
    await outcome(edit.requestId);
    const again = await call("POST", "/image-edits", edit);
    expect(again.status).toBe(200);
    expect((again.body as { edit: ImageEditView }).edit).toMatchObject({ requestId: edit.requestId, state: "ready" });
    expect(service.submissions).toHaveLength(1);

    const reused = await call("POST", "/image-edits", { ...edit, region: { ...REGION, x: 0 } });
    expect(refusal(reused)).toBe("IMAGE_EDIT_ID_REUSED");
    expect(service.submissions).toHaveLength(1);
  });

  it("refuses a request whose digests, size or steps do not describe the attached picture", async () => {
    const other = picture(GREEN);
    const small = picture(BLUE, 4, 4);
    const base = request();
    for (const [code, edit] of [
      ["IMAGE_EDIT_SOURCE_MISMATCH", request({ source: { ...base.source, digest: digestOf(other) as never } })],
      ["IMAGE_EDIT_SOURCE_MISMATCH", request({ input: { ...base.input, digest: digestOf(other) as never } })],
      ["IMAGE_EDIT_SOURCE_MISMATCH", request({}, small)],
      ["IMAGE_EDIT_SOURCE_MISMATCH", request({ transformations: [{ kind: "adjust", revisionId: "another", brightness: 0, contrast: 0 }] })],
      ["IMAGE_EDIT_SOURCE_MISMATCH", request({
        transformations: [
          { kind: "provider-edit", requestId: randomUUID(), region: REGION, inputSha256: "b".repeat(64), outputSha256: "c".repeat(64) },
          ...base.transformations,
        ],
      })],
      ["ATTACHMENT_NOT_AVAILABLE", request({ source: { ...base.source, attachmentId: "att_someone_elses" as never } })],
      ["IMAGE_EDIT_PROVIDER_CHANGED", request({ provider: "another-service" })],
      ["INVALID_SCHEMA", request({ region: { x: 0, y: 0, width: WIDTH, height: HEIGHT } })],
      ["INVALID_SCHEMA", request({ region: { x: 7, y: 0, width: 2, height: 1 } })],
    ] as const) expect(refusal(await call("POST", "/image-edits", edit))).toBe(code);
    expect(service.submissions).toHaveLength(0);
  });

  it("refuses a picture larger than the service returns before anything is sent", async () => {
    const { offer, ...calls } = services.imageEditProvider!;
    services.imageEditProvider = { ...calls, offer: { ...offer, maxPixels: WIDTH * HEIGHT - 1 } };
    expect(refusal(await call("POST", "/image-edits", request()))).toBe("IMAGE_EDIT_TOO_LARGE");
    expect(service.submissions).toHaveLength(0);
  });

  it("keeps a running edit on the version it was sent for while a task finishes and messages arrive", async () => {
    service.outcome = "hold";
    services.imageEditTiming = { ...services.imageEditTiming, giveUpMs: 10_000 };
    const edit = request();
    await sent(edit);
    const deps = {
      db: services.runtime.db, nodeId: services.runtime.identity.nodeId, now: () => new Date().toISOString() as never, newId: services.conductor.newId,
    };
    const task = createTask(deps, {
      conversationId: conversationId as never, goal: "a coding task",
      principal: { principalId: services.runtime.identity.ownerPrincipalId as never, kind: "user", nodeId: services.runtime.identity.nodeId as never },
    });
    applyTaskEvent(deps, task.taskId, "resolve.start");
    applyTaskEvent(deps, task.taskId, "resolve.failed");
    await call("POST", "/attachments", { conversationId, filename: "scene.png", mime: "image/png", contentBase64: picture(GREEN).toString("base64") });

    service.outcome = "ready";
    expect(await outcome(edit.requestId)).toMatchObject({ state: "ready", decision: "open", source: edit.source, inputDigest: edit.input.digest });
    expect(service.submissions).toHaveLength(1);
  });

  it("makes one edit of a picture at a time", async () => {
    service.outcome = "hold";
    await sent(request());
    expect(refusal(await call("POST", "/image-edits", request({ region: { ...REGION, x: 0 } })))).toBe("IMAGE_EDIT_BUSY");
    await imageEditsSettled(services);
    expect(service.submissions).toHaveLength(1);
  });
});

describe("a copy of a picture that is no plain PNG", () => {
  beforeEach(allow);

  /** Attach a file, and a request that sends a PNG copy of it. */
  async function copyOf(bytes: Buffer, mime: "image/jpeg" | "image/webp" | "image/png", over: Partial<ImageEditRequest> = {}, image = picture(BLUE)) {
    const stored = await call("POST", "/attachments", { conversationId, filename: `sea.${mime.slice(6)}`, mime, contentBase64: bytes.toString("base64") });
    const { attachmentId: id } = (stored.body as { attachmentRef: { attachmentId: string } }).attachmentRef;
    const base = request({}, image);
    return request({ source: { ...base.source, attachmentId: id as never, digest: digestOf(bytes) as never, copy: { from: mime } }, ...over }, image);
  }

  it.each([
    ["a camera's JPEG", "image/jpeg", jpegHead(WIDTH, HEIGHT)],
    ["a photo that was taken on its side", "image/jpeg", jpegHead(HEIGHT, WIDTH, 6)],
    ["a WebP from a page", "image/webp", webpHead("lossy", WIDTH, HEIGHT)],
    ["a PNG only a browser could read", "image/png", picture([90, 90, 90, 255])],
  ] as const)("is sent for %s, and the record says it was a copy and of what", async (_name, mime, bytes) => {
    const edit = await copyOf(bytes, mime);
    await sent(edit);
    const done = await outcome(edit.requestId);
    expect(done).toMatchObject({
      state: "ready", inputDigest: edit.input.digest,
      source: { digest: digestOf(bytes), copy: { from: mime }, filename: `sea.${mime.slice(6)}` },
    });
    // The service got the PNG that was asked for and nothing of the file it was made from.
    expect(service.submissions).toHaveLength(1);
    expect(digestOf(service.submissions[0]!.image)).toBe(edit.input.digest);
    expect(getTask(services.runtime.db, effectOf(edit.requestId).taskId)?.goal).toContain(`a PNG copy of “sea.${mime.slice(6)}”`);
    const kept = await call("GET", `/attachments/${edit.source.attachmentId}/content`);
    expect(Buffer.from(kept.binary!.bytes).equals(bytes)).toBe(true);
    // It survives a restart as it was recorded.
    await restart();
    expect((await outcome(edit.requestId)).source.copy).toEqual({ from: mime });
  });

  it("sends nothing when the copy is not of that original, not its size, not a PNG or not the one that was digested", async () => {
    const jpeg = jpegHead(WIDTH, HEIGHT);
    const good = await copyOf(jpeg, "image/jpeg");
    const { copy: _none, ...plain } = good.source;
    const notPng = jpegHead(WIDTH, HEIGHT);
    const cases: [string, ImageEditRequest][] = [
      ["said to be a plain PNG", { ...good, source: plain }],
      ["said to be another kind", { ...good, source: { ...good.source, copy: { from: "image/webp" } } }],
      ["another original", { ...good, source: { ...good.source, digest: digestOf(original) as never } }],
      ["another size", await copyOf(jpegHead(WIDTH + 1, HEIGHT), "image/jpeg")],
      ["turned, though the file does not say so", await copyOf(jpegHead(HEIGHT, WIDTH), "image/jpeg")],
      ["changed on the way", { ...good, input: { ...good.input, contentBase64: picture(GREEN).toString("base64") } }],
      ["no PNG", { ...good, input: { mimeType: "image/png", digest: digestOf(notPng) as never, contentBase64: notPng.toString("base64") } }],
    ];
    for (const [name, edit] of cases) {
      const refused = await call("POST", "/image-edits", { ...edit, requestId: randomUUID() });
      expect([name, refused.status, refusal(refused)]).toEqual([name, 409, "IMAGE_EDIT_SOURCE_MISMATCH"]);
    }
    expect(service.submissions).toHaveLength(0);
  });

  it("keeps every gate a PNG has: no key, no allowance, a rule, and one request is sent once", async () => {
    const edit = await copyOf(jpegHead(WIDTH, HEIGHT), "image/jpeg");
    await call("DELETE", "/image-edits/key");
    expect(refusal(await call("POST", "/image-edits", edit))).toBe("IMAGE_EDIT_NO_KEY");
    await call("PUT", "/image-edits/key", { provider: "bfl-flux-erase", value: KEY });
    await call("PUT", `/preferences/${IMAGE_EDIT_ALLOWANCE_PREFERENCE}`, { value: null });
    expect(refusal(await call("POST", "/image-edits", edit))).toBe("IMAGE_EDIT_NOT_ALLOWED");
    expect((await call("POST", "/image-edits", edit, { [MACHINE_SURFACE_HEADER]: "mcp" })).status).toBe(403);
    expect(service.submissions).toHaveLength(0);
    await allow();
    await sent(edit);
    await outcome(edit.requestId);
    expect((await call("POST", "/image-edits", edit)).status).toBe(200);
    expect(service.submissions).toHaveLength(1);
  });

  it("sends only the marked part's surroundings of a picture the service would not take whole", async () => {
    const { offer, ...calls } = services.imageEditProvider!;
    services.imageEditProvider = { ...calls, offer: { ...offer, maxPixels: WIDTH * HEIGHT } };
    const part = { x: 30, y: 12, width: WIDTH, height: HEIGHT };
    const region = { x: 32, y: 13, width: 3, height: 2 };
    const jpeg = jpegHead(40, 20);
    const edit = await copyOf(jpeg, "image/jpeg", { part, region });
    await sent(edit);
    const done = await outcome(edit.requestId);
    expect(done).toMatchObject({ state: "ready", part, region, output: { width: WIDTH, height: HEIGHT } });
    // The mark is where it was, counted from the corner of what was sent.
    const [submission] = service.submissions;
    const result = Buffer.from((await call("GET", `/image-edits/${edit.requestId}/result`)).binary!.bytes);
    expect(result.equals(paintMarked(submission!, GREEN))).toBe(true);
    const whole = await copyOf(jpegHead(WIDTH, HEIGHT), "image/jpeg", { region: REGION });
    await sent(whole);
    await outcome(whole.requestId);
    expect(service.submissions[1]!.mask.equals(submission!.mask)).toBe(true);

    for (const [code, over] of [
      ["IMAGE_EDIT_SOURCE_MISMATCH", { part: { ...part, x: 33 }, region: { ...region, x: 34 } }],
      ["INVALID_SCHEMA", { part, region: { ...region, x: 29 } }],
      ["INVALID_SCHEMA", { part, region: part }],
      ["INVALID_SCHEMA", { part: { ...part, width: 4 }, region }],
      ["IMAGE_EDIT_SOURCE_MISMATCH", { region: REGION }],
    ] as const) expect(refusal(await call("POST", "/image-edits", await copyOf(jpeg, "image/jpeg", over))), JSON.stringify(over)).toBe(code);
    expect(service.submissions).toHaveLength(2);
  });

  it("tells only a page that asks, and keeps from an older one what it could not read", async () => {
    const plain = request();
    await sent(plain);
    await outcome(plain.requestId);
    const copy = await copyOf(jpegHead(WIDTH, HEIGHT), "image/jpeg");
    await sent(copy);
    await outcome(copy.requestId);
    expect((await call("GET", "/image-edits/provider")).body).not.toHaveProperty("copies");
    expect(imageEditSetupSchema.parse((await call("GET", "/image-edits/provider?copies=1")).body).copies).toBe(true);
    const listed = async (query: string) => imageEditListSchema.parse((await call("GET", `/image-edits?conversation=${conversationId}${query}`)).body).edits.map(({ requestId }) => requestId).sort();
    expect(await listed("")).toEqual([plain.requestId]);
    expect(await listed("&copies=1")).toEqual([plain.requestId, copy.requestId].sort());
  });
});

describe("an edit that did not end well", () => {
  beforeEach(allow);

  it.each([
    [401, "key-refused"], [402, "no-credit"], [403, "key-refused"], [422, "rejected"], [429, "rate-limited"],
  ] as const)("records an answer of %i as refused, with nothing owed", async (status, reason) => {
    service.onSubmit = { status };
    const { requestId } = await sent(request());
    expect(await outcome(requestId)).toMatchObject({ state: "failed", reason, charge: { kind: "none" }, canCheck: false });
    expect(effectOf(requestId).state).toBe("failed");
  });

  it("records a service that cannot be reached as not sent", async () => {
    await service.close();
    const { requestId } = await sent(request());
    expect(await outcome(requestId)).toMatchObject({ state: "failed", reason: "unreachable", charge: { kind: "none" } });
  });

  it.each([["error", "provider-error"], ["moderated", "moderated"]] as const)(
    "says a charge is possible when an accepted edit ends as %s", async (ending, reason) => {
      service.outcome = ending;
      const { requestId } = await sent(request());
      const done = await outcome(requestId);
      expect(done).toMatchObject({ state: "failed", reason, canCheck: false });
      expect(done.charge.kind).not.toBe("none");
      expect(effectOf(requestId).state).toBe("failed");
    });

  it("refuses a result of the wrong size, keeps none of it, and still counts the request as carried out", async () => {
    service.render = () => picture(GREEN, WIDTH * 2, HEIGHT * 2);
    const { requestId } = await sent(request());
    const done = await outcome(requestId);
    expect(done).toMatchObject({ state: "failed", reason: "wrong-size", charge: { kind: "reported" } });
    expect(done.result).toBeUndefined();
    expect((await call("GET", `/image-edits/${requestId}/result`)).status).toBe(404);
    expect(effectOf(requestId).state).toBe("confirmed");
  });

  it("refuses a result that is not the picture type asked for", async () => {
    service.render = () => Buffer.from("not a picture");
    const { requestId } = await sent(request());
    expect(await outcome(requestId)).toMatchObject({ state: "failed", reason: "unreadable-result" });
  });

  it("never sends again after an answer was lost, until the person does so on purpose", async () => {
    service.onSubmit = "drop";
    const edit = request();
    await sent(edit);
    expect(await outcome(edit.requestId)).toMatchObject({ state: "unknown", reason: "no-answer", charge: { kind: "possible" }, canCheck: false });
    expect(effectOf(edit.requestId).state).toBe("unknown");
    expect(service.submissions).toHaveLength(1);
    // The inbox speaks of the photo and leads back to it: the answer is given there, not recorded here.
    const [asked, ...more] = await notices();
    if (asked === undefined) throw new Error("the inbox asks nothing");
    expect(more).toEqual([]);
    expect(asked.title).toBe("Chưa rõ kết quả một lần sửa ảnh");
    expect(asked.body).toContain("“scene.png” đã được gửi tới dịch vụ ảnh nhưng không có trả lời");
    expect(asked.actions?.filter(({ placement }) => placement !== "menu").map(({ id }) => id)).toEqual(["open"]);
    expect(JSON.stringify((await call("GET", "/suggestions")).body)).not.toContain("scene.png");

    // The same request, and the same edit under a fresh id, are both refused a second submission.
    expect((await call("POST", "/image-edits", edit)).status).toBe(200);
    expect(refusal(await call("POST", "/image-edits", request()))).toBe("IMAGE_EDIT_OUTCOME_UNKNOWN");
    expect(refusal(await call("POST", `/image-edits/${edit.requestId}/check`, {}))).toBe("IMAGE_EDIT_CANNOT_CHECK");
    expect(service.submissions).toHaveLength(1);

    service.onSubmit = "accept";
    const retry = await sent(request({ retryOf: edit.requestId }));
    expect(retry.retryOf).toBe(edit.requestId);
    expect((await outcome(retry.requestId)).state).toBe("ready");
    expect(service.submissions).toHaveLength(2);
    // The repeated request now speaks for the earlier one, whose own outcome is still nobody's to invent.
    expect(await outcome(edit.requestId)).toMatchObject({ state: "unknown", decision: "discarded" });
    expect(await notices()).toEqual([]);
    expect(refusal(await call("POST", "/image-edits", request({ retryOf: retry.requestId })))).toBe("IMAGE_EDIT_RETRY_INVALID");
  });

  it("lets one lost edit be repeated once, so a second window that still shows it cannot pay again", async () => {
    service.onSubmit = "drop";
    const lost = await sent(request());
    await outcome(lost.requestId);
    service.onSubmit = "accept";
    const repeated = await sent(request({ retryOf: lost.requestId }));
    expect((await outcome(repeated.requestId)).state).toBe("ready");
    expect(refusal(await call("POST", "/image-edits", request({ retryOf: lost.requestId })))).toBe("IMAGE_EDIT_RETRY_INVALID");
    expect(service.submissions).toHaveLength(2);
  });

  it("checks a lost edit and its one deliberate retry beyond the visible page", async () => {
    service.onSubmit = "drop";
    const lost = await sent(request());
    expect((await outcome(lost.requestId)).state).toBe("unknown");
    addHistory(lost.requestId, 50);
    const visible = imageEditListSchema.parse((await call("GET", `/image-edits?attachment=${attachmentId}`)).body);
    expect(visible.edits).toHaveLength(50);
    expect(visible.edits.some((edit) => edit.requestId === lost.requestId)).toBe(false);
    expect(refusal(await call("POST", "/image-edits", request()))).toBe("IMAGE_EDIT_OUTCOME_UNKNOWN");
    expect(refusal(await call("POST", "/image-edits", request({ retryOf: visible.edits[0]!.requestId })))).toBe("IMAGE_EDIT_OUTCOME_UNKNOWN");
    service.onSubmit = "accept";
    const retry = await sent(request({ retryOf: lost.requestId }));
    expect((await outcome(retry.requestId)).state).toBe("ready");
    addHistory(lost.requestId, 50);
    expect(refusal(await call("POST", "/image-edits", request({ retryOf: lost.requestId })))).toBe("IMAGE_EDIT_RETRY_INVALID");
    expect(service.submissions).toHaveLength(2);
  });

  it("checks for a running edit beyond the visible page before accepting another area", async () => {
    service.outcome = "hold";
    services.imageEditTiming = { ...services.imageEditTiming, giveUpMs: 10_000 };
    const active = await sent(request());
    await expect.poll(() => service.lookups.length).toBeGreaterThan(0);
    addHistory(active.requestId, 50);
    expect(refusal(await call("POST", "/image-edits", request({ region: { ...REGION, x: 0 } })))).toBe("IMAGE_EDIT_BUSY");
    service.outcome = "ready";
    expect((await outcome(active.requestId)).state).toBe("ready");
    expect(service.submissions).toHaveLength(1);
  });

  it("can be asked about again when the node could not keep a finished result", async () => {
    const blobs = join(dir, "blobs");
    // The original was already read. By the time the picture comes back there is nowhere to keep it.
    service.render = (submission) => {
      renameSync(blobs, `${blobs}-aside`);
      writeFileSync(blobs, "in the way");
      return paintMarked(submission, GREEN);
    };
    const { requestId } = await sent(request());
    expect(await outcome(requestId)).toMatchObject({ state: "unknown", reason: "lost-contact", canCheck: true, charge: { kind: "reported" } });
    expect(effectOf(requestId).state).toBe("unknown");
    rmSync(blobs);
    renameSync(`${blobs}-aside`, blobs);
    service.render = (submission) => paintMarked(submission, GREEN);
    expect((await call("POST", `/image-edits/${requestId}/check`, {})).status).toBe(202);
    expect((await outcome(requestId)).state).toBe("ready");
    expect(service.submissions).toHaveLength(1);
  });

  it("treats a server error after a submission as unknown, because the request may have been taken", async () => {
    service.onSubmit = { status: 503 };
    const { requestId } = await sent(request());
    expect(await outcome(requestId)).toMatchObject({ state: "unknown", reason: "no-answer" });
  });

  it("stops waiting for a slow edit without giving it up, and finds its result later by the service's own id", async () => {
    service.outcome = "hold";
    const { requestId } = await sent(request());
    expect(await outcome(requestId)).toMatchObject({ state: "unknown", reason: "still-running", canCheck: true });
    expect(effectOf(requestId).state).toBe("unknown");
    expect(await notices()).toHaveLength(1);

    service.outcome = "ready";
    expect((await call("POST", `/image-edits/${requestId}/check`, {})).status).toBe(202);
    expect((await outcome(requestId)).state).toBe("ready");
    expect(service.submissions).toHaveLength(1);
    expect(effectOf(requestId).state).toBe("confirmed");
    expect(getTask(services.runtime.db, effectOf(requestId).taskId)?.state).toBe("succeeded");
    // The question the inbox asked has been answered by the service itself.
    expect(await notices()).toEqual([]);
  });

  it("says so when the service no longer knows an accepted edit", async () => {
    service.outcome = "gone";
    const { requestId } = await sent(request());
    expect(await outcome(requestId)).toMatchObject({ state: "unknown", reason: "not-found", charge: { kind: "reported" } });
    expect(service.submissions).toHaveLength(1);
  });

  it("never takes one request's result for another when the service hands out the same id twice", async () => {
    const first = await sent(request());
    const known = await outcome(first.requestId);
    service.nextId = known.providerRequestId;
    const second = await sent(request({ region: { ...REGION, x: 0 } }));
    const done = await outcome(second.requestId);
    expect(done).toMatchObject({ state: "unknown", reason: "id-reused", canCheck: false });
    expect(done.providerRequestId).toBeUndefined();
    expect(done.result).toBeUndefined();
    expect((await outcome(first.requestId)).result).toEqual(known.result);
  });
});

describe("across a restart", () => {
  beforeEach(allow);

  it("recovers interrupted and accepted requests behind a hundred earlier unknowns without resubmitting", async () => {
    service.onSubmit = "drop";
    const lost = await sent(request({ region: { ...REGION, x: 0 } }));
    await outcome(lost.requestId);
    addHistory(lost.requestId, 100, "unknown");
    const interrupted = await sent(request({ region: { ...REGION, x: 1 } }));
    await outcome(interrupted.requestId);
    service.onSubmit = "accept";
    service.outcome = "hold";
    const accepted = await sent(request());
    await imageEditsSettled(services);
    killedWhileOut(accepted.requestId);
    services.runtime.db.prepare("UPDATE image_edits SET state = 'submitting' WHERE request_id = ?").run(interrupted.requestId);
    service.outcome = "ready";
    expect(await restart()).toEqual({ asked: 1, unknown: 1 });
    expect(await outcome(interrupted.requestId)).toMatchObject({ state: "unknown", reason: "interrupted" });
    expect((await outcome(accepted.requestId)).state).toBe("ready");
    expect(service.submissions).toHaveLength(3);
  });

  it("goes on with an accepted edit by the service's own id and never submits it again", async () => {
    service.outcome = "hold";
    const edit = request();
    await sent(edit);
    // The node gives up its wait; the row is what the next process finds.
    await imageEditsSettled(services);
    killedWhileOut(edit.requestId);
    service.outcome = "ready";
    services.runtime.db.prepare("DELETE FROM notifications").run();
    expect(await restart()).toEqual({ asked: 1, unknown: 0 });
    expect(await notices()).toEqual([]);

    const done = await outcome(edit.requestId);
    expect(done).toMatchObject({ state: "ready", source: edit.source, inputDigest: edit.input.digest });
    expect(service.submissions).toHaveLength(1);
    const effect = effectOf(edit.requestId);
    expect(effect).toMatchObject({ state: "confirmed", submitAttempts: 1 });
    expect(getTask(services.runtime.db, effect.taskId)?.state).toBe("succeeded");
    // Nothing in the conversation calls this outcome unknown, or asks for a check the node already made itself.
    expect((await call("GET", `/conversations/${conversationId}/timeline`)).body).toMatchObject({ messages: [] });
    expect((await call("POST", "/image-edits", edit)).status).toBe(200);
    expect(service.submissions).toHaveLength(1);
  });

  it("calls an edit it was still sending when it stopped unknown, and submits nothing", async () => {
    const edit = request();
    await sent(edit);
    await imageEditsSettled(services);
    // The state a node killed between writing the request down and hearing back leaves behind.
    services.runtime.db.prepare("UPDATE image_edits SET state = 'submitting', provider_request_id = NULL, poll_url = NULL, blob_path = NULL").run();
    expect(await restart()).toEqual({ asked: 0, unknown: 1 });
    expect(await outcome(edit.requestId)).toMatchObject({ state: "unknown", reason: "interrupted", canCheck: false });
    expect(service.submissions).toHaveLength(1);
  });

  it("keeps a finished edit, its lineage and the original as they were", async () => {
    const edit = request();
    await sent(edit);
    const before = await outcome(edit.requestId);
    await restart();
    expect(imageEditListSchema.parse((await call("GET", `/image-edits?attachment=${attachmentId}`)).body).edits).toEqual([before]);
    const kept = await call("GET", `/attachments/${attachmentId}/content`);
    expect(digestOf(kept.binary!.bytes)).toBe(digestOf(original));
  });
});

describe("what the person does with a result", () => {
  beforeEach(allow);

  const decide = (requestId: string, decision: string) => call("POST", `/image-edits/${requestId}/decision`, { decision });

  it("frees a discarded result's bytes, and keeps an adopted one that a later edit is built on", async () => {
    const first = request();
    await sent(first);
    const { result } = await outcome(first.requestId);
    const file = join(dir, "blobs", `${result!.digest.slice(7, 39)}.png`);
    expect(digestOf(readFileSync(file))).toBe(result!.digest);
    expect((await decide(first.requestId, "adopted")).status).toBe(200);

    const second = request({
      region: { ...REGION, x: 0 },
      transformations: [
        ...first.transformations,
        { kind: "provider-edit", requestId: first.requestId, region: REGION, inputSha256: "b".repeat(64), outputSha256: "c".repeat(64) },
        { kind: "adjust", revisionId: "rev-bright", brightness: 0, contrast: 0 },
      ],
    });
    await sent(second);
    await outcome(second.requestId);
    addHistory(first.requestId, 500);
    expect(refusal(await decide(first.requestId, "discarded"))).toBe("IMAGE_EDIT_IN_USE");
    expect(existsSync(file)).toBe(true);

    const files = readdirSync(join(dir, "blobs")).length;
    expect((await decide(second.requestId, "discarded")).status).toBe(200);
    expect(readdirSync(join(dir, "blobs")).length).toBeLessThanOrEqual(files);
    expect((await decide(first.requestId, "discarded")).status).toBe(200);
    expect(existsSync(file)).toBe(false);
    expect((await outcome(first.requestId)).result).toBeUndefined();
  });

  it("puts an undone adoption back among the waiting results, and nothing else", async () => {
    const { requestId } = await sent(request());
    const { result } = await outcome(requestId);
    await decide(requestId, "adopted");
    expect((await decide(requestId, "open")).status).toBe(200);
    expect(await outcome(requestId)).toMatchObject({ decision: "open", result });
    for (const settled of ["exported", "discarded"]) {
      expect((await decide(requestId, settled)).status).toBe(200);
      expect(refusal(await decide(requestId, "open"))).toBe("IMAGE_EDIT_NOT_ADOPTED");
    }
  });

  it("does not keep a result for an edit the person stopped waiting for, and still records what the service did", async () => {
    service.outcome = "hold";
    services.imageEditTiming = { ...services.imageEditTiming, giveUpMs: 10_000 };
    const { requestId } = await sent(request());
    await expect.poll(() => service.lookups.length).toBeGreaterThan(0);
    expect((await decide(requestId, "discarded")).status).toBe(200);
    service.outcome = "ready";
    const done = await outcome(requestId);
    expect(done).toMatchObject({ state: "ready", decision: "discarded" });
    expect(done.result).toBeUndefined();
    expect(effectOf(requestId).state).toBe("confirmed");
  });

  it("has nothing to adopt before there is a result", async () => {
    service.onSubmit = { status: 402 };
    const { requestId } = await sent(request());
    await outcome(requestId);
    expect(refusal(await decide(requestId, "adopted"))).toBe("IMAGE_EDIT_NO_RESULT");
  });

  const deleteTheConversation = async () => {
    const { deleteConversation } = await import("../src/application/conversation-delete.ts");
    writeRegisteredPreference({ db: services.runtime.db, now: () => new Date().toISOString() as never }, {
      principalId: services.runtime.identity.ownerPrincipalId,
      key: EXECUTION_POLICY_PREFERENCE_KEY,
      value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "autonomous" },
      source: "user",
    });
    return deleteConversation({
      db: services.runtime.db, nodeId: services.runtime.identity.nodeId, principalId: services.runtime.identity.ownerPrincipalId,
      dataDir: dir, now: () => new Date().toISOString() as never,
    }, { conversationId, locale: "en", mint: () => { throw new Error("no confirmation is expected"); } });
  };

  it("goes with its conversation, result included", async () => {
    const { requestId } = await sent(request());
    const { result } = await outcome(requestId);
    const file = join(dir, "blobs", `${result!.digest.slice(7, 39)}.png`);
    expect(await deleteTheConversation()).toMatchObject({ deleted: true });
    expect(getImageEdit(services.runtime.db, requestId)).toBeUndefined();
    expect(existsSync(file)).toBe(false);
  });

  it("holds its conversation while its outcome is unknown, and lets it be deleted once the person drops the edit", async () => {
    service.onSubmit = "drop";
    const { requestId } = await sent(request());
    expect((await outcome(requestId)).state).toBe("unknown");
    expect(await deleteTheConversation()).not.toMatchObject({ deleted: true });
    expect((await decide(requestId, "discarded")).status).toBe(200);
    // Nothing will ever say how it ended. The photo must not stay on this node for that.
    expect(await deleteTheConversation()).toMatchObject({ deleted: true });
    expect(getImageEdit(services.runtime.db, requestId)).toBeUndefined();
    expect((await call("GET", `/attachments/${attachmentId}/content`)).status).toBe(404);
  });
});

describe("the service's own addresses", () => {
  const job = {
    image: picture(BLUE), region: REGION, instruction: { action: "remove-object" as const },
    output: { width: WIDTH, height: HEIGHT, mimeType: "image/png" as const },
  };
  const { signal } = new AbortController();

  it("sends the key only to the provider's API hosts and never with a download", async () => {
    const calls: { url: string; key: string | null }[] = [];
    const provider = createBflErase({
      fetch: async (input, init) => {
        const url = String(input);
        calls.push({ url, key: new Headers(init?.headers).get("x-key") });
        if (url.endsWith("/erase-v1")) return Response.json({ id: "one", polling_url: "https://api.eu.bfl.ai/v1/get_result?id=one" });
        if (url.includes("get_result")) return Response.json({ id: "one", status: "Ready", result: { sample: "https://delivery.eu.bfl.ai/one.png?sig=x" } });
        return new Response(new Uint8Array(picture(GREEN)));
      },
    });
    const accepted = await provider.submit(job, { key: KEY, signal });
    if (accepted.kind !== "accepted") throw new Error(accepted.kind);
    expect((await provider.lookup(accepted, { key: KEY, signal })).kind).toBe("ready");
    expect(calls).toEqual([
      { url: "https://api.bfl.ai/v1/flux-tools/erase-v1", key: KEY },
      { url: "https://api.eu.bfl.ai/v1/get_result?id=one", key: KEY },
      { url: "https://delivery.eu.bfl.ai/one.png?sig=x", key: null },
    ]);
  });

  it.each([
    "https://api.bfl.ai.evil.example/v1/get_result?id=one",
    "http://api.bfl.ai/v1/get_result?id=one",
    "https://user:pass@api.bfl.ai/v1/get_result?id=one",
    "https://127.0.0.1/v1/get_result?id=one",
  ])("asks at the documented address instead of %s", async (pollingUrl) => {
    const provider = createBflErase({ fetch: async () => Response.json({ id: "one", polling_url: pollingUrl }) });
    expect(await provider.submit(job, { key: KEY, signal })).toMatchObject({ kind: "accepted", pollUrl: "https://api.bfl.ai/v1/get_result?id=one" });
    const asked: string[] = [];
    const guarded = createBflErase({ fetch: async (input) => { asked.push(String(input)); return Response.json({}); } });
    expect((await guarded.lookup({ providerRequestId: "one", pollUrl: pollingUrl }, { key: KEY, signal })).kind).toBe("unreachable");
    expect(asked).toEqual([]);
  });

  it("does not download a result from any other host", async () => {
    const asked: string[] = [];
    const provider = createBflErase({
      fetch: async (input) => {
        asked.push(String(input));
        return Response.json({ id: "one", status: "Ready", result: { sample: "https://files.example/one.png" } });
      },
    });
    expect(await provider.lookup({ providerRequestId: "one", pollUrl: "https://api.bfl.ai/v1/get_result?id=one" }, { key: KEY, signal }))
      .toMatchObject({ kind: "failed", reason: "unreadable-result" });
    expect(asked).toHaveLength(1);
  });
});
