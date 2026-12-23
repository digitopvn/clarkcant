import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  resourceReferenceRequestSchema,
  resourceReferenceResponseSchema,
  resourceReferenceSchema,
  sameReference,
  useOfReference,
  type Instant,
  type ResourceOperation,
  type ResourceReference,
} from "@clarkcant/contracts";
import { allRows, createConversation, upsertTask } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { handleRequest, type GatewayResponse } from "../src/gateway.ts";
import { referenceLabel, type ResourceNow } from "../src/resource-readers.ts";
import { createResourceReferences, resourceReferencesOf, type ResourceReferences } from "../src/resource-references.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/** A reference is a description and never permission: each case below is one way the node says no at the moment of use. */

const AT = "2026-12-01T09:00:00.000Z" as Instant;
const later = (ms: number): Instant => new Date(Date.parse(AT) + ms).toISOString() as Instant;

let dir: string;
let nodes: NodeServices[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-references-"));
  nodes = [];
});
afterEach(async () => {
  for (const node of nodes) node.runtime.close();
  await removeTestDirectory(dir);
});

function boot(name: string): NodeServices {
  const services = bootNodeServices({ dataDir: join(dir, name), label: name });
  nodes.push(services);
  return services;
}
const owner = (services: NodeServices) => services.runtime.identity.ownerPrincipalId;

/** A made-up kind whose state the test holds, so each thing that can change is changed on its own. */
function lamp(services: NodeServices): { references: ResourceReferences; state: { now: ResourceNow | undefined } } {
  const references = createResourceReferences({ db: services.runtime.db, nodeId: services.runtime.identity.nodeId });
  const state = { now: { label: "Desk lamp", revision: "1", sensitivity: "internal", operations: ["view", "act"] } as ResourceNow | undefined };
  references.register("lamp", ({ resourceId, principalId }) => (resourceId === "lamp_1" && principalId === owner(services) ? state.now : undefined));
  return { references, state };
}

const request = (extra: object = {}) =>
  resourceReferenceRequestSchema.parse({
    v: 1, clientId: "client_desktop", kind: "lamp", resourceId: "lamp_1", source: { surface: "canvas" }, operations: ["view", "act"], ...extra,
  });

function issued(references: ResourceReferences, services: NodeServices, extra: object = {}): ResourceReference {
  const result = references.issue({ principalId: owner(services), request: request(extra), at: AT });
  if (!result.ok) throw new Error(result.code);
  return result.reference;
}

describe("using a reference", () => {
  const using = (services: NodeServices, references: ResourceReferences, reference: ResourceReference, operation: ResourceOperation = "act", at = AT) => {
    const result = references.resolve({ principalId: owner(services), use: useOfReference(reference, operation), at });
    return result.ok ? "ok" : result.code;
  };

  it("works while everything is as it was, and says nothing about where the resource is", () => {
    const services = boot("a");
    const { references } = lamp(services);
    const reference = issued(references, services);
    expect(resourceReferenceSchema.parse(reference)).toEqual(reference);
    expect(JSON.stringify(reference)).not.toContain("lamp_1");
    expect(references.resolve({ principalId: owner(services), use: useOfReference(reference, "act"), at: AT })).toMatchObject({ ok: true, resourceId: "lamp_1" });
  });

  it("is refused once it has expired", () => {
    const services = boot("a");
    const { references } = lamp(services);
    const reference = issued(references, services, { ttlMs: 60_000 });
    expect(using(services, references, reference, "act", later(59_999))).toBe("ok");
    expect(using(services, references, reference, "act", later(60_000))).toBe("REFERENCE_EXPIRED");
  });

  it("is refused once it has been revoked", () => {
    const services = boot("a");
    const { references } = lamp(services);
    const reference = issued(references, services);
    expect(references.revoke({ principalId: owner(services), handle: reference.handle, at: AT })).toBe(true);
    expect(using(services, references, reference)).toBe("REFERENCE_REVOKED");
    expect(references.revoke({ principalId: owner(services), handle: "rref_none", at: AT })).toBe(false);
  });

  it("is refused once the resource has changed, and when an older version is presented", () => {
    const services = boot("a");
    const { references, state } = lamp(services);
    const reference = issued(references, services);
    expect(using(services, references, { ...reference, revision: "0" })).toBe("REFERENCE_STALE");
    state.now = { ...(state.now as ResourceNow), revision: "2" };
    expect(using(services, references, reference)).toBe("REFERENCE_STALE");
    // Claiming the newer version does not make the older pointing a newer one.
    expect(using(services, references, { ...reference, revision: "2" })).toBe("REFERENCE_STALE");
  });

  it("asks for permission at the time of use, not at the time of pointing", () => {
    const services = boot("a");
    const { references, state } = lamp(services);
    const reference = issued(references, services);
    state.now = { ...(state.now as ResourceNow), operations: ["view"] };
    expect(using(services, references, reference, "act")).toBe("REFERENCE_NOT_ALLOWED");
    expect(using(services, references, reference, "view")).toBe("ok");
    // And something allowed since is not allowed to a reference that never had it.
    state.now = { ...state.now, operations: ["view", "act", "edit"] };
    expect(using(services, references, reference, "edit")).toBe("REFERENCE_NOT_ALLOWED");
    // What the holder writes on it changes nothing.
    expect(using(services, references, { ...reference, operations: ["edit"], ttlMs: null }, "edit")).toBe("REFERENCE_NOT_ALLOWED");
    state.now = undefined;
    expect(using(services, references, reference, "view")).toBe("REFERENCE_GONE");
  });

  it("is unknown to another principal, and once the node has forgotten it", () => {
    const services = boot("a");
    const { references } = lamp(services);
    const reference = issued(references, services);
    expect(references.resolve({ principalId: "prin_other", use: useOfReference(reference, "view"), at: AT })).toMatchObject({ code: "REFERENCE_UNKNOWN" });
    expect(references.revoke({ principalId: "prin_other", handle: reference.handle, at: AT })).toBe(false);
    expect(using(services, lamp(services).references, reference)).toBe("REFERENCE_UNKNOWN");
  });
});

describe("the references a running node has", () => {
  it("are the same ones for every module, whichever part of the runtime it was handed", () => {
    const { runtime } = boot("a");
    expect(resourceReferencesOf({ db: runtime.db, identity: runtime.identity })).toBe(resourceReferencesOf(runtime));
  });
});

describe("two computers that hold something by the same name", () => {
  it("never resolve each other's references", () => {
    const [left, right] = [boot("left"), boot("right")];
    const pointed = [left, right].map((services) => {
      createConversation(services.runtime.db, { conversationId: "conv_same", homeNodeId: services.runtime.identity.nodeId, title: "Quarterly report", at: AT } as never);
      const references = resourceReferencesOf(services.runtime);
      const result = references.issue({
        principalId: owner(services), at: AT, request: request({ kind: "conversation", resourceId: "conv_same", operations: ["read"] }),
      });
      if (!result.ok) throw new Error(result.code);
      return { references, reference: result.reference };
    });
    const [onLeft, onRight] = pointed as [(typeof pointed)[0], (typeof pointed)[0]];
    expect([onLeft.reference.label, onLeft.reference.kind]).toEqual([onRight.reference.label, onRight.reference.kind]);
    expect(onLeft.reference.revision).toBe(onRight.reference.revision);
    expect(sameReference(onLeft.reference, onRight.reference)).toBe(false);

    const use = (at: typeof onLeft, services: NodeServices, reference: ResourceReference) =>
      at.references.resolve({ principalId: owner(services), use: useOfReference(reference, "read"), at: AT });
    expect(use(onLeft, left, onLeft.reference)).toMatchObject({ ok: true });
    expect(use(onLeft, left, onRight.reference)).toMatchObject({ ok: false, code: "REFERENCE_WRONG_NODE" });
    expect(use(onRight, right, onLeft.reference)).toMatchObject({ ok: false, code: "REFERENCE_WRONG_NODE" });
    // Rewritten to name this computer, the handle is still one it never issued.
    expect(use(onLeft, left, { ...onRight.reference, nodeId: onLeft.reference.nodeId })).toMatchObject({ code: "REFERENCE_UNKNOWN" });
  });
});

describe("keeping a reference", () => {
  it("is the only thing that writes one down", () => {
    const services = boot("a");
    const { references } = lamp(services);
    const stored = () => allRows(services.runtime.db, "SELECT * FROM kept_resource_references");
    const [kept, passing] = [issued(references, services, { ttlMs: 1_000 }), issued(references, services, { ttlMs: 1_000 })];
    expect(stored()).toEqual([]);
    expect(references.keep({ principalId: owner(services), handle: kept.handle, at: AT })).toMatchObject({ ok: true, reference: { ttlMs: null } });
    expect(stored()).toHaveLength(1);

    // A new process: the kept one is known and no longer expires, the other was never written.
    const after = lamp(services);
    const use = (reference: ResourceReference) =>
      after.references.resolve({ principalId: owner(services), use: useOfReference(reference, "view"), at: later(86_400_000) });
    expect(after.references.kept(owner(services)).map((reference) => reference.handle)).toEqual([kept.handle]);
    expect(use(kept)).toMatchObject({ ok: true });
    expect(use(passing)).toMatchObject({ code: "REFERENCE_UNKNOWN" });

    // Kept is not trusted: it is still checked, and still revocable.
    after.state.now = { ...(after.state.now as ResourceNow), operations: [] };
    expect(use(kept)).toMatchObject({ code: "REFERENCE_NOT_ALLOWED" });
    after.references.revoke({ principalId: owner(services), handle: kept.handle, at: AT });
    expect(use(kept)).toMatchObject({ code: "REFERENCE_REVOKED" });
    expect(after.references.kept(owner(services))).toEqual([]);
  });

  it("is refused for one that has expired, was revoked or is stale", () => {
    const services = boot("a");
    const { references, state } = lamp(services);
    const keep = (reference: ResourceReference, at = AT) => references.keep({ principalId: owner(services), handle: reference.handle, at });
    expect(keep(issued(references, services, { ttlMs: 10 }), later(10))).toMatchObject({ code: "REFERENCE_EXPIRED" });
    const revoked = issued(references, services);
    references.revoke({ principalId: owner(services), handle: revoked.handle, at: AT });
    expect(keep(revoked)).toMatchObject({ code: "REFERENCE_REVOKED" });
    const stale = issued(references, services);
    state.now = { ...(state.now as ResourceNow), revision: "9" };
    expect(keep(stale)).toMatchObject({ code: "REFERENCE_STALE" });
  });
});

describe("pointing at something", () => {
  it("is refused for what is not there, what cannot be done with it, and a kind nobody reads", () => {
    const services = boot("a");
    const { references } = lamp(services);
    const point = (extra: object) => references.issue({ principalId: owner(services), request: request(extra), at: AT });
    expect(point({ resourceId: "lamp_2" })).toMatchObject({ code: "RESOURCE_NOT_FOUND" });
    expect(point({ operations: ["transfer"] })).toMatchObject({ code: "REFERENCE_NOT_ALLOWED" });
    expect(point({ revision: "0" })).toMatchObject({ code: "REFERENCE_STALE" });
    expect(point({ kind: "toaster" })).toMatchObject({ code: "REFERENCE_KIND_UNSUPPORTED" });
    expect(() => references.register("lamp", () => undefined)).toThrow("already registered");
  });

  it("holds a bounded number that nobody kept, the oldest making room", () => {
    const services = boot("a");
    const references = createResourceReferences({ db: services.runtime.db, nodeId: services.runtime.identity.nodeId, memoryLimit: 2 });
    references.register("lamp", () => ({ label: "Desk lamp", revision: "1", sensitivity: "internal", operations: ["view", "act"] }));
    const [first, second, third] = [issued(references, services), issued(references, services), issued(references, services)];
    const known = [first, second, third].map((reference) => references.resolve({ principalId: owner(services), use: useOfReference(reference, "view"), at: AT }).ok);
    expect(known).toEqual([false, true, true]);
  });

  it("never puts a location on a machine in a label", () => {
    expect(["/srv/data/report.txt", "C:\\Users\\report.txt", "~/report.txt", "file:///srv/x", " \n "].map((name) => referenceLabel(name, "file"))).toEqual(
      ["file", "file", "file", "file", "file"],
    );
    expect(referenceLabel("Q3 and/or\nQ4", "file")).toBe("Q3 and/or Q4");
    expect(resourceReferenceRequestSchema.safeParse({ ...request(), label: "/srv/data/report.txt" }).success).toBe(false);
  });
});

describe("over the wire", () => {
  it("points, checks, keeps, lists and revokes, each refusal with its own code", async () => {
    const services = boot("a");
    let clock = AT as string;
    const call = (method: string, path: string, body?: unknown): Promise<GatewayResponse> =>
      handleRequest({ services, now: () => clock as never }, {
        method, path, query: {}, headers: { authorization: `Bearer ${services.runtime.identity.localToken}` }, body: body === undefined ? "" : JSON.stringify(body),
      });
    const { db, identity } = services.runtime;
    createConversation(db, { conversationId: "conv_1", homeNodeId: identity.nodeId, at: AT });
    const task = (revision: number) =>
      upsertTask(db, { taskId: "task_1", conversationId: "conv_1", homeNodeId: identity.nodeId, state: "running", revision, goal: "Review the report", createdAt: AT, updatedAt: AT } as never);
    task(1);
    const point = { v: 1, clientId: "client_desktop", kind: "task", resourceId: "task_1", source: { surface: "chat", conversationId: "conv_1" } };
    const made = await call("POST", "/workspace/references", point);
    expect(made.status).toBe(201);
    const { reference } = resourceReferenceResponseSchema.parse(made.body);
    expect(reference).toMatchObject({ nodeId: identity.nodeId, label: "Review the report", operations: ["view", "read"], sensitivity: "internal" });

    const check = (changes: object = {}, operation: ResourceOperation = "read") =>
      call("POST", "/workspace/references/check", { ...useOfReference(reference, operation), ...changes });
    expect(await check()).toMatchObject({ status: 200, body: { kept: false } });
    expect(await check({ nodeId: "node_elsewhere" })).toMatchObject({ status: 409, body: { code: "REFERENCE_WRONG_NODE" } });
    expect(await check({ handle: "rref_other" })).toMatchObject({ status: 404, body: { code: "REFERENCE_UNKNOWN" } });
    expect(await check({}, "edit")).toMatchObject({ status: 403, body: { code: "REFERENCE_NOT_ALLOWED" } });
    expect(await check({ operations: ["edit"] })).toMatchObject({ status: 400, body: { code: "INVALID_SCHEMA" } });
    clock = later(3_600_000);
    expect(await check()).toMatchObject({ status: 410, body: { code: "REFERENCE_EXPIRED" } });
    clock = AT;

    expect(await call("POST", `/workspace/references/${reference.handle}/keep`)).toMatchObject({ status: 200, body: { kept: true } });
    clock = later(3_600_000);
    expect(await check()).toMatchObject({ status: 200, body: { kept: true } });
    expect(await call("GET", "/workspace/references")).toMatchObject({ status: 200, body: { references: [{ handle: reference.handle, ttlMs: null }] } });
    task(2);
    expect(await check()).toMatchObject({ status: 409, body: { code: "REFERENCE_STALE" } });
    expect(await call("DELETE", `/workspace/references/${reference.handle}`)).toMatchObject({ status: 200, body: { revoked: true } });
    expect(await check()).toMatchObject({ status: 410, body: { code: "REFERENCE_REVOKED" } });
    expect(await call("DELETE", "/workspace/references/rref_other")).toMatchObject({ status: 404 });
    expect(await call("POST", "/workspace/references", { ...point, resourceId: "task_none" })).toMatchObject({ status: 404, body: { code: "RESOURCE_NOT_FOUND" } });
  });
});
