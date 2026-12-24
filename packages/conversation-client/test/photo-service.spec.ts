import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { imageEditRequestSchema, type ImageEditRequest, type ImageEditSetup, type ImageEditView } from "@clarkcant/contracts";

import { GatewayError } from "../src/api.ts";
import { decodePhotoPng, encodePhotoPng, type Pixels } from "../src/local-photo-png.ts";
import { removeMarkedObject, type PhotoRevision, type RemovalInput } from "../src/local-photo-removal.ts";
import { photoPixels, type LocalPhoto, type PhotoRegion } from "../src/local-photo.ts";
import { unfinishedEdits } from "../src/PhotoEditRecovery.tsx";
import { rebuildVersions, serviceRequest, serviceRequestsIn, serviceRevision, transformationsOf } from "../src/photo-service-edit.ts";
import { partToSend, preparePhotoCopy } from "../src/photo-service-copy.ts";
import { PhotoServiceJob, type PhotoServiceClient, type PhotoServiceState } from "../src/photo-service-job.ts";
import { EARLIER_VERSION, restoreServiceEdit } from "../src/photo-service-restore.ts";

const WIDTH = 6;
const HEIGHT = 4;
const region: PhotoRegion = { x: 1, y: 1, width: 2, height: 2 };
const other: PhotoRegion = { x: 4, y: 1, width: 1, height: 2 };

function image(paint: (x: number, y: number) => number[]): Pixels {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) data.set(paint(x, y), (y * WIDTH + x) * 4);
  return { width: WIDTH, height: HEIGHT, data };
}
const digest = (data: Uint8Array | Uint8ClampedArray) => createHash("sha256").update(data).digest("hex");
const at = ({ data }: Pixels, x: number, y: number) => [...data.subarray((y * WIDTH + x) * 4, (y * WIDTH + x) * 4 + 4)];

const source = image((x, y) => [40 + x, 100 + y, 160, 255]);
const photo: LocalPhoto = { source: source as ImageData, sha256: "f".repeat(64) };
const start: PhotoRevision = { id: photo.sha256, brightness: 0, contrast: 0 };
const bright: PhotoRevision = { id: "bright", brightness: 10, contrast: 0 };
/** What a service returns: green where it was asked, and a slightly different picture everywhere else. */
const green = image(() => [20, 180, 40, 255]);
const input = (edit: PhotoRevision, revision: number, area = region): RemovalInput => ({ originalSha256: photo.sha256, revision, edit, region: area });
const context = { photo, attachmentId: "att_one", conversationId: "conv_one", provider: "an-image-service" };
const signal = new AbortController().signal;

function viewOf(request: ImageEditRequest, over: Partial<ImageEditView> = {}): ImageEditView {
  const { requestId, conversationId, region: marked, instruction, transformations, output } = request;
  return {
    requestId, conversationId, region: marked, instruction, transformations, output, ...(request.part && { part: request.part }),
    source: { ...request.source, filename: "scene.png" },
    inputDigest: request.input.digest,
    provider: { id: request.provider, name: "Image Service" },
    state: "running", decision: "open", charge: { kind: "possible" }, canCheck: false,
    createdAt: "2026-12-23T00:00:00.000Z" as ImageEditView["createdAt"], updatedAt: "2026-12-23T00:00:00.000Z" as ImageEditView["updatedAt"],
    ...over,
  };
}

/** A node as the page sees one: it keeps each request once, and a test says how each one ends. */
function fakeNode() {
  const kept = new Map<string, ImageEditView>();
  const posts: string[] = [];
  const node = {
    kept, posts, down: false, decisions: [] as string[], result: green,
    end(requestId: string, over: Partial<ImageEditView>) { kept.set(requestId, { ...kept.get(requestId)!, ...over }); },
  };
  const read = (requestId: string): ImageEditView => {
    if (node.down) throw new TypeError("fetch failed");
    const view = kept.get(requestId);
    if (!view) throw new GatewayError(404, "IMAGE_EDIT_NOT_FOUND", "no such photo edit");
    return view;
  };
  const client: PhotoServiceClient = {
    imageEditSetup: () => Promise.reject(new Error("not asked here")) as Promise<ImageEditSetup>,
    allowImageEdits: async () => undefined,
    async sendImageEdit(request) {
      posts.push(request.requestId);
      if (!kept.has(request.requestId)) kept.set(request.requestId, viewOf(imageEditRequestSchema.parse(request)));
      return read(request.requestId);
    },
    imageEdit: async (requestId) => read(requestId),
    async imageEdits() {
      if (node.down) throw new TypeError("fetch failed");
      return [...kept.values()].reverse();
    },
    async imageEditResult(requestId) { read(requestId); return await encodePhotoPng(node.result); },
    async checkImageEdit(requestId) { node.end(requestId, { state: "running" }); return read(requestId); },
    async decideImageEdit(requestId, decision) {
      node.decisions.push(`${requestId}:${decision}`);
      node.end(requestId, { decision });
      return read(requestId);
    },
  };
  return { node, client };
}

const settled = async (job: PhotoServiceJob, phase: PhotoServiceState["phase"]) => {
  await vi.waitFor(() => expect(job.read().phase).toBe(phase), { timeout: 5_000 });
  return job.read();
};

describe("a request about one version of a photo", () => {
  it("names the exact picture, version, area and steps, and sends the version's own pixels", async () => {
    const request = imageEditRequestSchema.parse(await serviceRequest(crypto.randomUUID(), input(bright, 1), { ...context, text: "  remove the bin " }));
    const png = Buffer.from(request.input.contentBase64, "base64");
    expect(request).toMatchObject({
      source: { attachmentId: "att_one", digest: `sha256:${photo.sha256}`, revisionId: "bright" },
      region, instruction: { action: "remove-object", text: "remove the bin" },
      transformations: [{ kind: "adjust", revisionId: "bright", brightness: 10, contrast: 0 }],
      output: { width: WIDTH, height: HEIGHT },
    });
    expect(request.input.digest).toBe(`sha256:${digest(png)}`);
    const sent = await decodePhotoPng(new Uint8Array(png).buffer, signal);
    expect(digest(sent.data)).toBe(digest(photoPixels(source, bright).data));
    expect(request.source.pixelSha256).toBe(digest(sent.data));
  });

  it("takes only the marked area from the service's picture and leaves the original's pixels alone", async () => {
    const before = digest(source.data);
    const result = await serviceRevision(photo, input(bright, 1), "request", await encodePhotoPng(green), signal);
    const made = photoPixels(source, result);
    expect(at(made, 1, 1)).toEqual([20, 180, 40, 255]);
    expect(at(made, 0, 0)).toEqual(at(photoPixels(source, bright), 0, 0));
    expect(result.fill).toMatchObject({ requestId: "request", inputSha256: digest(photoPixels(source, bright).data), outputSha256: digest(made.data) });
    expect(digest(source.data)).toBe(before);
  });

  it("refuses a result of another size", async () => {
    const small = await encodePhotoPng({ width: 1, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255]) });
    await expect(serviceRevision(photo, input(bright, 1), "request", small, signal)).rejects.toThrow("size");
  });

  it("makes a version again from its steps, through adjustments, a fill on this device and an earlier service result", async () => {
    const { patch, ...digests } = await removeMarkedObject({ id: "local", source, adjustment: bright, region: other });
    const local: PhotoRevision = {
      id: "local", brightness: 0, contrast: 20, region,
      fill: { ...input(bright, 1, other), provider: "local-edge-fill@1", inputSha256: digests.inputSha256, outputSha256: digests.outputSha256, patch },
    };
    const first = await serviceRevision(photo, input(local, 2), "11111111-1111-4111-8111-111111111111", await encodePhotoPng(green), signal);
    const last: PhotoRevision = { ...first, id: "last", brightness: -5 };
    expect(serviceRequestsIn(last)).toEqual([first.id]);
    expect(transformationsOf(last).map(({ kind }) => kind)).toEqual(["adjust", "local-fill", "adjust", "provider-edit", "adjust"]);

    const view = viewOf(await serviceRequest(crypto.randomUUID(), input(last, 4), context));
    const resultOf = vi.fn(async () => await encodePhotoPng(green));
    const versions = await rebuildVersions(photo, view, resultOf, signal);
    expect(versions.map(({ id }) => id)).toEqual([photo.sha256, "bright", "local", "last"]);
    expect(digest(photoPixels(source, versions.at(-1)!).data)).toBe(digest(photoPixels(source, last).data));
    expect(resultOf).toHaveBeenCalledExactlyOnceWith(first.id);

    // A kept result that is no longer the one the version was built on is refused, not passed off as the version.
    const changed = async () => await encodePhotoPng(image(() => [1, 2, 3, 255]));
    await expect(rebuildVersions(photo, view, changed, signal)).rejects.toThrow("again");
    await expect(rebuildVersions({ ...photo, sha256: "0".repeat(64) }, view, resultOf, signal)).rejects.toThrow("another picture");
  });
});

describe("what of a version is sent", () => {
  const view = { x: 0, y: 0, width: 5000, height: 3000 };

  it("is all of it when the service takes that much, and otherwise as much around the mark as it takes", () => {
    const small = { x: 0, y: 0, width: 2000, height: 2000 };
    expect(partToSend(small, { x: 5, y: 5, width: 10, height: 10 }, 4_000_000)).toBe(small);
    const cases: [mark: PhotoRegion, part: PhotoRegion][] = [
      [{ x: 2400, y: 1400, width: 200, height: 200 }, { x: 1500, y: 500, width: 2000, height: 2000 }],
      // At a corner, and wider or higher than a square would hold.
      [{ x: 0, y: 2900, width: 100, height: 100 }, { x: 0, y: 1000, width: 2000, height: 2000 }],
      [{ x: 100, y: 10, width: 4000, height: 200 }, { x: 100, y: 0, width: 4000, height: 1000 }],
      [{ x: 4900, y: 0, width: 50, height: 2500 }, { x: 3400, y: 0, width: 1600, height: 2500 }],
    ];
    for (const [mark, part] of cases) expect(partToSend(view, mark, 4_000_000)).toEqual(part);
    // A long, low picture gives the side it has.
    expect(partToSend({ x: 0, y: 0, width: 8000, height: 1000 }, { x: 0, y: 0, width: 10, height: 10 }, 4_000_000)).toEqual({ x: 0, y: 0, width: 4000, height: 1000 });
  });

  it("stays inside what a cut version shows, and holds nothing when the mark alone is too much", () => {
    const cut = { x: 1000, y: 500, width: 2500, height: 2500 };
    expect(partToSend(cut, { x: 1000, y: 500, width: 100, height: 100 }, 4_000_000)).toEqual({ x: 1000, y: 500, width: 2000, height: 2000 });
    expect(partToSend(view, view, 4_000_000)).toBeUndefined();
    expect(partToSend(view, { x: 0, y: 0, width: 2000, height: 2000 }, 4_000_000)).toBeUndefined();
  });
});

describe("a copy of a photo that is no plain PNG, and a part of one", () => {
  const jpeg: LocalPhoto = { ...photo, converted: "image/jpeg" };
  const part: PhotoRegion = { x: 1, y: 0, width: 4, height: 4 };
  const cut: PhotoRevision = { id: "cut", brightness: 10, contrast: 0, saturation: -100, crop: part };
  const greenPart = async () => await encodePhotoPng({ width: 4, height: 4, data: green.data.slice(0, 4 * 4 * 4) });

  it("says what kind of file the copy was made from, and sends exactly the bytes whose size was shown", async () => {
    const copy = await preparePhotoCopy(jpeg, cut, part);
    const request = imageEditRequestSchema.parse(await serviceRequest(crypto.randomUUID(), input(cut, 1), { ...context, photo: jpeg, copy }));
    expect(request).toMatchObject({
      source: { digest: `sha256:${photo.sha256}`, copy: { from: "image/jpeg" }, pixelSha256: digest(photoPixels(source, cut).data) },
      region, part, output: { width: 4, height: 4 },
      transformations: [{ kind: "adjust", revisionId: "cut", brightness: 10, contrast: 0, saturation: -100, crop: part }],
    });
    const png = Buffer.from(request.input.contentBase64, "base64");
    expect(png.equals(copy.png)).toBe(true);
    const sent = await decodePhotoPng(new Uint8Array(png).buffer, signal);
    expect(digest(sent.data)).toBe(digest(photoPixels(source, cut, false, part).data));
  });

  it("puts a part's result back where the mark was, and refuses one the size of the whole", async () => {
    const result = await serviceRevision(photo, input(cut, 1), "request", await greenPart(), signal, part);
    const made = photoPixels(source, result);
    const [red, g, blue] = at(green, 0, 0);
    expect(at(made, 1, 1)).toEqual([red, g, blue, 255]);
    expect(at(made, 2, 2)).toEqual([red, g, blue, 255]);
    expect(at(made, 3, 1)).toEqual(at(photoPixels(source, cut), 3, 1));
    expect(result).toMatchObject({ crop: part, fill: { part } });
    await expect(serviceRevision(photo, input(cut, 1), "request", await encodePhotoPng(green), signal, part)).rejects.toThrow("size");
  });

  it("makes a cut version again after a reload, with a result that was made from a part", async () => {
    const first = await serviceRevision(jpeg, input(cut, 1), "22222222-2222-4222-8222-222222222222", await greenPart(), signal, part);
    const last: PhotoRevision = { ...first, id: "last", brightness: 0, contrast: 0, saturation: 30 };
    const request = imageEditRequestSchema.parse(await serviceRequest(crypto.randomUUID(), input(last, 2, other), { ...context, photo: jpeg, part }));
    expect(request.transformations.map((step) => step.kind === "provider-edit" ? step.part : step.kind)).toEqual(["adjust", part, "adjust"]);

    const { node, client } = fakeNode();
    const view = { ...viewOf(request), state: "ready" as const };
    node.kept.set(view.requestId, view);
    const { versions, outcome } = await restoreServiceEdit(
      { ...client, imageEditResult: greenPart }, jpeg, "att_one", { edits: [start], current: 0, service: new PhotoServiceJob() }, signal,
    );
    expect(outcome).toBe("restored");
    expect(versions.edits.map(({ id, crop }) => [id, crop])).toEqual([[photo.sha256, undefined], ["cut", part], ["last", part]]);
    expect(await settled(versions.service, "ready")).toMatchObject({ result: { crop: part, fill: { region: other, part } } });
  });

  it("sends nothing when the copy that was agreed to is of another version", async () => {
    const { node, client } = fakeNode();
    const job = new PhotoServiceJob();
    job.start(client, [start, bright], input(bright, 1), { ...context, copy: await preparePhotoCopy(photo, start, { x: 0, y: 0, width: WIDTH, height: HEIGHT }) });
    expect(await settled(job, "refused")).toMatchObject({ code: "NOT_PREPARED" });
    expect(node.posts).toEqual([]);
  });
});

describe("following one request", () => {
  it("ties a late result to the version it was asked for, whatever was edited meanwhile", async () => {
    const { node, client } = fakeNode();
    const job = new PhotoServiceJob();
    expect(job.start(client, [start, bright], input(bright, 1), context)).toBe(true);
    // One at a time: a second press while it runs sends nothing.
    expect(job.start(client, [start, bright], input(start, 0), context)).toBe(false);
    await vi.waitFor(() => expect(node.posts).toHaveLength(1));
    const [requestId] = node.posts;
    node.end(requestId!, { state: "ready" });
    const done = await settled(job, "ready");
    expect(done).toMatchObject({ requestId, input: { edit: bright, revision: 1 }, result: { id: requestId, fill: { edit: bright, region } } });
    job.settle(client, "adopted");
    expect(job.read().phase).toBe("idle");
    expect(node.decisions).toEqual([`${requestId}:adopted`]);
    expect(node.posts).toHaveLength(1);
  });

  it("says that a result was dropped on another screen when it is wanted here, and stays quiet when the node is only away", async () => {
    for (const [cause, told] of [[new GatewayError(409, "IMAGE_EDIT_NO_RESULT", "gone"), 1], [new TypeError("fetch failed"), 0]] as const) {
      const { node, client } = fakeNode();
      const job = new PhotoServiceJob();
      job.start(client, [start], input(start, 0), context);
      await vi.waitFor(() => expect(node.posts).toHaveLength(1));
      node.end(node.posts[0]!, { state: "ready" });
      await settled(job, "ready");
      const gone = vi.fn();
      const decideImageEdit = vi.fn(() => Promise.reject(cause));
      job.settle({ ...client, decideImageEdit }, "adopted", gone);
      await vi.waitFor(() => expect(decideImageEdit).toHaveBeenCalledOnce());
      await new Promise((resolve) => setTimeout(resolve));
      expect(gone).toHaveBeenCalledTimes(told);
      expect(job.read().phase).toBe("idle");
    }
  });

  it("repeats only the same request when the node does not answer, and says the page is offline meanwhile", async () => {
    const { node, client } = fakeNode();
    node.down = true;
    const job = new PhotoServiceJob();
    job.start(client, [start], input(start, 0), context);
    await vi.waitFor(() => expect(job.read()).toMatchObject({ phase: "working", offline: true }));
    node.down = false;
    await vi.waitFor(() => expect(node.posts.length).toBeGreaterThan(1), { timeout: 5_000 });
    expect(new Set(node.posts).size).toBe(1);
    expect(node.kept.size).toBe(1);
    node.end(node.posts[0]!, { state: "ready" });
    await settled(job, "ready");
  });

  it("reports a refusal as nothing sent, by its code", async () => {
    const { client } = fakeNode();
    const job = new PhotoServiceJob();
    job.start({ ...client, sendImageEdit: () => Promise.reject(new GatewayError(409, "IMAGE_EDIT_BUSY", "busy")) }, [start], input(start, 0), context);
    expect(await settled(job, "refused")).toMatchObject({ code: "IMAGE_EDIT_BUSY" });
  });

  it("does not call a sent edit unsent when the page is signed out or its result is dropped elsewhere", async () => {
    for (const [status, code] of [[401, "WEB_SESSION_ENDED"], [404, "IMAGE_EDIT_NO_RESULT"]] as const) {
      const { node, client } = fakeNode();
      const job = new PhotoServiceJob();
      job.start(client, [start], input(start, 0), context);
      await vi.waitFor(() => expect(node.posts).toHaveLength(1));
      const refusing: PhotoServiceClient = {
        ...client,
        imageEdit: async () => { throw new GatewayError(status, code, "no"); },
      };
      const requestId = node.posts[0]!;
      job.settle({ ...client, decideImageEdit: async () => node.kept.get(requestId)! }, "discarded");
      job.resume(refusing, photo, input(start, 0), node.kept.get(requestId)!);
      expect(await settled(job, "refused")).toMatchObject({ requestId, code, sent: true });

      // Opening the photo again looks at the same request instead of leaving the person to send another.
      node.end(requestId, { state: "ready" });
      await restoreServiceEdit(client, photo, "att_one", { edits: [start], current: 0, service: job }, signal);
      expect(await settled(job, "ready")).toMatchObject({ requestId });
      expect(node.posts).toEqual([requestId]);
    }
  });

  it("does not call a try unsent when the node went silent and then signed the page out", async () => {
    const { client } = fakeNode();
    let tries = 0;
    const job = new PhotoServiceJob();
    job.start({
      ...client,
      async sendImageEdit() {
        if (++tries === 1) throw new TypeError("fetch failed");
        throw new GatewayError(401, "WEB_SESSION_ENDED", "signed out");
      },
    }, [start], input(start, 0), context);
    expect(await settled(job, "refused")).toMatchObject({ sent: true });
  });

  it("stops at an unknown outcome, asks again only when told to, and never sends again by itself", async () => {
    const { node, client } = fakeNode();
    const job = new PhotoServiceJob();
    job.start(client, [start], input(start, 0), context);
    await vi.waitFor(() => expect(node.posts).toHaveLength(1));
    const requestId = node.posts[0]!;
    node.end(requestId, { state: "unknown", reason: "still-running", canCheck: true });
    expect(await settled(job, "unknown")).toMatchObject({ reason: "still-running" });
    const checking = job.check(client, photo);
    node.end(requestId, { state: "ready" });
    await checking;
    expect(job.read().phase).toBe("ready");
    expect(node.posts).toHaveLength(1);
  });

  it("sends nothing after the person stopped waiting, and discards what had already left", async () => {
    const { node, client } = fakeNode();
    const early = new PhotoServiceJob();
    early.start(client, [start], input(start, 0), context);
    early.settle(client, "discarded");
    let arrived: (() => void) | undefined;
    const slow: PhotoServiceClient = {
      ...client,
      async sendImageEdit(request) {
        await new Promise<void>((resolve) => { arrived = resolve; });
        return client.sendImageEdit(request);
      },
    };
    const late = new PhotoServiceJob();
    late.start(slow, [start], input(start, 0), context);
    await vi.waitFor(() => expect(arrived).toBeDefined());
    // By now the first one would have been sent, had stopping not kept it back.
    expect(node.posts).toEqual([]);
    late.settle(slow, "discarded");
    arrived!();
    await vi.waitFor(() => expect(node.decisions).toEqual([`${node.posts[0]!}:discarded`]));
    expect(late.read().phase).toBe("idle");
  });
});

describe("a page that forgot the photo's versions", () => {
  const known = () => ({ edits: [start], current: 0, service: new PhotoServiceJob() });
  const asked = async (edit = bright) => viewOf(await serviceRequest(crypto.randomUUID(), input(edit, 1), context));

  it("reopens the version that was sent and offers its result beside it", async () => {
    const { node, client } = fakeNode();
    const view = { ...await asked(), state: "ready" as const };
    node.kept.set(view.requestId, view);
    const { versions, outcome } = await restoreServiceEdit(client, photo, "att_one", known(), signal);
    expect(outcome).toBe("restored");
    expect(versions.edits.map(({ id }) => id)).toEqual([photo.sha256, "bright"]);
    expect(versions.current).toBe(1);
    expect(await settled(versions.service, "ready")).toMatchObject({ requestId: view.requestId, input: { revision: 1 } });
    expect(node.posts).toEqual([]);
  });

  it("reopens an adopted result as the version in use, one undo away from its input", async () => {
    const { node, client } = fakeNode();
    const view = { ...await asked(), state: "ready" as const, decision: "adopted" as const };
    node.kept.set(view.requestId, view);
    const { versions } = await restoreServiceEdit(client, photo, "att_one", known(), signal);
    expect(versions.edits.map(({ id }) => id)).toEqual([photo.sha256, "bright", view.requestId]);
    expect(versions.current).toBe(2);
    expect(versions.service.read().phase).toBe("idle");
  });

  it("leaves versions the page still holds as they are, and only offers a result they miss", async () => {
    const { node, client } = fakeNode();
    const view = { ...await asked(), state: "ready" as const };
    node.kept.set(view.requestId, view);
    const darker: PhotoRevision = { id: "darker", brightness: -10, contrast: 0 };
    const live = { edits: [start, darker], current: 0, service: new PhotoServiceJob() };
    const { versions, outcome } = await restoreServiceEdit(client, photo, "att_one", live, signal);
    expect(outcome).toBeUndefined();
    expect(versions.edits).toBe(live.edits);
    expect(versions.current).toBe(0);
    expect(await settled(live.service, "ready")).toMatchObject({ input: { revision: EARLIER_VERSION, edit: { id: "bright" } } });
  });

  it("opens the plain original when nothing is kept, the node is silent, or the version cannot be made again", async () => {
    const { node, client } = fakeNode();
    const fresh = known();
    expect(await restoreServiceEdit(client, photo, "att_one", fresh, signal)).toEqual({ versions: fresh });
    const view = await asked();
    node.kept.set(view.requestId, { ...view, source: { ...view.source, pixelSha256: "0".repeat(64) } });
    expect(await restoreServiceEdit(client, photo, "att_one", fresh, signal)).toEqual({ versions: fresh, outcome: "failed" });
    node.down = true;
    expect(await restoreServiceEdit(client, photo, "att_one", fresh, signal)).toEqual({ versions: fresh });
    expect(fresh.service.read().phase).toBe("idle");
  });

  it("lists each picture once, by its newest edit that is not finished with", async () => {
    const view = await asked();
    const second = { ...view.source, attachmentId: "att_two" as ImageEditView["source"]["attachmentId"] };
    const edits = [
      { ...view, requestId: "a", decision: "discarded" as const },
      { ...view, requestId: "b" },
      { ...view, requestId: "c", decision: "adopted" as const },
      { ...view, requestId: "d", source: second, decision: "exported" as const },
      { ...view, requestId: "e", source: second, decision: "adopted" as const },
    ];
    expect(unfinishedEdits(edits).map(({ requestId }) => requestId)).toEqual(["b", "e"]);
  });
});
