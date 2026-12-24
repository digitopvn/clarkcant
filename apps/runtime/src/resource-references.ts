import { randomBytes } from "node:crypto";

import {
  RESOURCE_REFERENCE_LIMITS,
  instantSchema,
  nodeIdSchema,
  referenceExpiresAt,
  resourceHandleIdSchema,
  type Instant,
  type NodeId,
  type ResourceOperation,
  type ResourceReference,
  type ResourceReferenceRequest,
  type ResourceReferenceUse,
  type ResourceRefusalCode,
} from "@clarkcant/contracts";
import {
  getKeptResourceReference,
  keepResourceReference,
  listKeptResourceReferences,
  revokeKeptResourceReference,
  type Database,
} from "@clarkcant/storage";

import { codePlaceId } from "./code-symbols.ts";
import type { Runtime } from "./node.ts";
import { BUILT_IN_RESOURCE_READERS, type ResourceNow, type ResourceReader } from "./resource-readers.ts";

/**
 * References to what a person pointed at: issued here, and resolved here alone.
 *
 * A handle is a random string that means something only to this node. Everything else a reference says is a
 * description, so nothing presented with one is believed: the node finds its own record by the handle and asks the
 * resource's reader what is true now. What was allowed when the person pointed is a ceiling, never the answer.
 *
 * A reference lives in memory and is gone with its time to live or with the process. Only one the person chose to keep
 * is written down (`kept_resource_references`).
 */

/** How many unkept references a node holds. The oldest make room: a person points again. */
const MEMORY_LIMIT = 2_000;
/** How many a person can keep. */
const KEPT_LIMIT = 500;

export type ReferenceRefusal = { ok: false; code: ResourceRefusalCode; message: string };

export type IssueRefusal =
  | ReferenceRefusal
  /** Nothing here by that id for this person. Whether somebody else holds it is not said. */
  | { ok: false; code: "RESOURCE_NOT_FOUND"; message: string };

export interface ResolvedReference {
  ok: true;
  reference: ResourceReference;
  /** The resource's own id, for the host module that acts on it. Never sent to whoever presented the handle. */
  resourceId: string;
  now: ResourceNow;
}

interface Held {
  reference: ResourceReference;
  principalId: string;
  resourceId: string;
  conversationId: string | undefined;
  revoked: boolean;
}

export interface ResourceReferences {
  /** Answer for one more kind of resource. A kind has one reader. */
  register(kind: string, reader: ResourceReader): void;
  issue(input: { principalId: string; request: ResourceReferenceRequest; at: Instant }): { ok: true; reference: ResourceReference } | IssueRefusal;
  /**
   * Whether this use is allowed now. Call it immediately before the operation, every time: it reads the resource and
   * the permission as they are, and a result kept for later says nothing.
   */
  resolve(input: { principalId: string; use: ResourceReferenceUse; at: Instant }): ResolvedReference | ReferenceRefusal;
  /** Write one down because the person asked. It stops expiring, and is still checked at every use. */
  keep(input: { principalId: string; handle: string; at: Instant }): { ok: true; reference: ResourceReference } | ReferenceRefusal | { ok: false; code: "REFERENCES_FULL"; message: string };
  /** `false`: this node knows no such reference of this person's. Revoking twice is the same as once. */
  revoke(input: { principalId: string; handle: string; at: Instant }): boolean;
  /** What this person pointed at of one kind and can still be used, newest first. Kept ones are not among them: they are of any age. */
  recent(input: { principalId: string; kind: string; at: Instant }): ResourceReference[];
  kept(principalId: string): ResourceReference[];
}

const refuse = (code: ResourceRefusalCode, message: string): ReferenceRefusal => ({ ok: false, code, message });

const UNKNOWN = refuse("REFERENCE_UNKNOWN", "this node does not know that reference; point at it again");

export function createResourceReferences(input: { db: Database; nodeId: string; memoryLimit?: number }): ResourceReferences {
  const { db } = input;
  const nodeId: NodeId = nodeIdSchema.parse(input.nodeId);
  const memoryLimit = input.memoryLimit ?? MEMORY_LIMIT;
  const readers = new Map<string, ResourceReader>(Object.entries(BUILT_IN_RESOURCE_READERS));
  const memory = new Map<string, Held>();

  function find(principalId: string, handle: string): Held | undefined {
    const held = memory.get(handle);
    if (held !== undefined) return held.principalId === principalId ? held : undefined;
    const kept = getKeptResourceReference(db, handle);
    if (kept === undefined || kept.ownerPrincipalId !== principalId) return undefined;
    return {
      reference: kept.reference,
      principalId,
      resourceId: kept.resourceId,
      conversationId: kept.conversationId,
      revoked: kept.revokedAt !== undefined,
    };
  }

  /** What stands between a reference and any use of it, before asking which use. */
  function standing(held: Held, at: Instant): ReferenceRefusal | { ok: true; now: ResourceNow } {
    const { reference } = held;
    if (held.revoked) return refuse("REFERENCE_REVOKED", "that reference was revoked");
    const expiresAt = referenceExpiresAt(reference);
    if (expiresAt !== null && Date.parse(expiresAt) <= Date.parse(at)) {
      return refuse("REFERENCE_EXPIRED", "that reference has expired; point at it again");
    }
    const reader = readers.get(reference.kind);
    if (reader === undefined) return refuse("REFERENCE_KIND_UNSUPPORTED", `this node cannot read a ${reference.kind}`);
    const now = reader({ db, resourceId: held.resourceId, principalId: held.principalId, at });
    if (now === undefined) return refuse("REFERENCE_GONE", "what that reference points at is no longer here");
    return { ok: true, now };
  }

  const stale = refuse("REFERENCE_STALE", "what that reference points at has changed since; look at it again");

  return {
    register(kind, reader) {
      if (readers.has(kind)) throw new Error(`a reader for ${kind} is already registered`);
      readers.set(kind, reader);
    },

    issue({ principalId, request, at }) {
      const resourceId = request.symbol === undefined ? request.resourceId : codePlaceId({ projectId: request.resourceId, ...request.symbol });
      const reader = readers.get(request.kind);
      if (reader === undefined) return refuse("REFERENCE_KIND_UNSUPPORTED", `this node cannot read a ${request.kind}`);
      const now = reader({ db, resourceId, principalId, at });
      if (now === undefined || now.operations.length === 0) {
        return { ok: false, code: "RESOURCE_NOT_FOUND", message: "there is nothing here by that id" };
      }
      if (request.revision !== undefined && request.revision !== now.revision) return stale;
      const operations: ResourceOperation[] = [...new Set(request.operations ?? now.operations.filter((operation) => operation === "view" || operation === "read"))];
      if (operations.length === 0 || operations.some((operation) => !now.operations.includes(operation))) {
        return refuse("REFERENCE_NOT_ALLOWED", "that cannot be done with it");
      }
      const reference: ResourceReference = {
        v: 1,
        handle: resourceHandleIdSchema.parse(`rref_${randomBytes(18).toString("base64url")}`),
        nodeId,
        clientId: request.clientId,
        kind: request.kind,
        label: request.label ?? now.label,
        source: request.source,
        revision: now.revision,
        observedAt: instantSchema.parse(at),
        ttlMs: request.ttlMs ?? RESOURCE_REFERENCE_LIMITS.defaultTtlMs,
        sensitivity: now.sensitivity,
        operations,
      };
      while (memory.size >= memoryLimit) {
        const oldest = memory.keys().next().value;
        if (oldest === undefined) break;
        memory.delete(oldest);
      }
      memory.set(reference.handle, {
        reference,
        principalId,
        resourceId,
        conversationId: now.conversationId ?? request.source.conversationId,
        revoked: false,
      });
      return { ok: true, reference };
    },

    resolve({ principalId, use, at }) {
      // Before anything is looked up: this node may well hold something by the same name, and it is not what was meant.
      if (use.nodeId !== nodeId) return refuse("REFERENCE_WRONG_NODE", "another computer holds what that reference points at");
      const held = find(principalId, use.handle);
      if (held === undefined) return UNKNOWN;
      const found = standing(held, at);
      if (!found.ok) return found;
      const { reference, resourceId } = held;
      if (!reference.operations.includes(use.operation) || !found.now.operations.includes(use.operation)) {
        return refuse("REFERENCE_NOT_ALLOWED", `that reference does not allow ${use.operation} now`);
      }
      if (use.revision !== reference.revision || found.now.revision !== reference.revision) return stale;
      return { ok: true, reference, resourceId, now: found.now };
    },

    keep({ principalId, handle, at }) {
      const held = find(principalId, handle);
      if (held === undefined) return UNKNOWN;
      const found = standing(held, at);
      if (!found.ok) return found;
      if (found.now.operations.length === 0) return refuse("REFERENCE_NOT_ALLOWED", "that is not yours to keep");
      if (found.now.revision !== held.reference.revision) return stale;
      if (held.reference.ttlMs === null) return { ok: true, reference: held.reference };
      if (listKeptResourceReferences(db, principalId, KEPT_LIMIT).length >= KEPT_LIMIT) {
        return { ok: false, code: "REFERENCES_FULL", message: "too many references are kept; let some go first" };
      }
      const reference: ResourceReference = { ...held.reference, ttlMs: null };
      keepResourceReference(db, { reference, ownerPrincipalId: principalId, resourceId: held.resourceId, conversationId: held.conversationId, at });
      // From here the stored one is the only one, so deleting its conversation or revoking it cannot leave another.
      memory.delete(handle);
      return { ok: true, reference };
    },

    revoke({ principalId, handle, at }) {
      const held = find(principalId, handle);
      if (held === undefined) return false;
      // Remembered as revoked for as long as an unkept one would have been, so using it says why.
      if (memory.has(handle)) memory.set(handle, { ...held, revoked: true });
      else revokeKeptResourceReference(db, handle, at);
      return true;
    },

    recent({ principalId, kind, at }) {
      const live = (held: Held): boolean => {
        const expiresAt = referenceExpiresAt(held.reference);
        return held.principalId === principalId && held.reference.kind === kind && !held.revoked && (expiresAt === null || Date.parse(expiresAt) > Date.parse(at));
      };
      return [...memory.values()].filter(live).map((held) => held.reference).reverse();
    },

    kept(principalId) {
      return listKeptResourceReferences(db, principalId, KEPT_LIMIT).map((entry) => entry.reference);
    },
  };
}

/** By the open database: a module may be handed the runtime itself or a copy of part of it. */
const byDatabase = new WeakMap<Database, ResourceReferences>();

/** The one set of references a running node has. A module that serves another kind of resource registers its reader here. */
export function resourceReferencesOf(runtime: Pick<Runtime, "db" | "identity">): ResourceReferences {
  let references = byDatabase.get(runtime.db);
  if (references === undefined) {
    references = createResourceReferences({ db: runtime.db, nodeId: runtime.identity.nodeId });
    byDatabase.set(runtime.db, references);
  }
  return references;
}
