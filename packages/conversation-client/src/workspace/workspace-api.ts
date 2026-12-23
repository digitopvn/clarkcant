import {
  readNodeView,
  resourceReferenceResponseSchema,
  resourceReferenceSchema,
  sceneCommandResponseSchema,
  sceneContentsResponseSchema,
  sceneConflictSchema,
  sceneDeltaSchema,
  sceneGroupSchema,
  sceneItemContentsSchema,
  sceneItemIdSchema,
  sceneItemSchema,
  sceneResolutionResponseSchema,
  sceneSnapshotSchema,
  sceneViewResponseSchema,
  workspaceSchema,
  type ResourceReference,
  type ResourceReferenceRequest,
  type ResourceReferenceResponse,
  type ResourceReferenceUse,
  type SceneCommandRequest,
  type SceneCommandResponse,
  type SceneContentsResponse,
  type SceneCursor,
  type SceneDelta,
  type SceneResolutionRequest,
  type SceneResolutionResponse,
  type SceneSnapshot,
  type SceneViewResponse,
  type SceneViewState,
  type Workspace,
} from "@clarkcant/contracts";

/**
 * The node's workspace routes as typed calls. No framework and no page: a browser, a worker and a test use it alike.
 *
 * The node may be newer than this app, so what it sends is read tolerantly where nothing is at stake: a field this app
 * does not know is ignored, and an item it cannot read is left out and named, never guessed at.
 */

/** One call to the node, answering its parsed body or throwing an error that carries the refusal's `status` and `code`. */
export type WorkspaceRequest = (
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
  init?: { keepalive?: true },
) => Promise<unknown>;

/** The node answered, and not in a form this app can use. */
export class WorkspaceAnswerError extends Error {
  readonly status = 200;
  readonly code = "MALFORMED_RESPONSE";
  constructor(cause: unknown) {
    super("the node's answer about the workspace does not match this app's contract", { cause });
    this.name = "WorkspaceAnswerError";
  }
}

/** Items the node sent that this app cannot show: a newer node may place kinds of thing this app has not heard of. */
export interface WithUnreadable {
  unreadableItemIds: string[];
}

export interface WorkspaceApi {
  /** The workspace and its default scene, made the first time. */
  open(): Promise<{ workspace: Workspace; scene: SceneSnapshot } & WithUnreadable>;
  snapshot(sceneId: string): Promise<{ scene: SceneSnapshot } & WithUnreadable>;
  /** Rejects with `CURSOR_EXPIRED` (410) when the node cannot find `after` in the history it keeps. */
  changes(sceneId: string, after: SceneCursor): Promise<{ delta: SceneDelta } & WithUnreadable>;
  /** What each item is showing. An item this app cannot read the description of is left out of it. */
  contents(sceneId: string): Promise<SceneContentsResponse>;
  apply(sceneId: string, request: SceneCommandRequest): Promise<SceneCommandResponse & WithUnreadable>;
  resolve(sceneId: string, conflictId: string, request: SceneResolutionRequest): Promise<SceneResolutionResponse & WithUnreadable>;
  view(sceneId: string, clientId: string): Promise<SceneViewResponse>;
  saveView(sceneId: string, clientId: string, view: SceneViewState, init?: { keepalive?: true }): Promise<SceneViewResponse>;
  references: {
    point(request: ResourceReferenceRequest): Promise<ResourceReferenceResponse>;
    /** Whether it may be used for that now. A refusal rejects with one of the `REFERENCE_…` codes. */
    check(use: ResourceReferenceUse): Promise<ResourceReferenceResponse>;
    kept(): Promise<ResourceReference[]>;
    keep(handle: string): Promise<ResourceReferenceResponse>;
    revoke(handle: string): Promise<void>;
  };
}

/** What `readNodeView` made of an answer, or the error for one it could not read. */
function answered<T>(result: { success: true; data: T } | { success: false; error: unknown }): T {
  if (!result.success) throw new WorkspaceAnswerError(result.error);
  return result.data;
}

function fields(candidate: unknown): Record<string, unknown> {
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) throw new WorkspaceAnswerError(candidate);
  return candidate as Record<string, unknown>;
}

const list = (entries: unknown): unknown[] => (Array.isArray(entries) ? entries : []);

/** Keep the entries this app can read. An item it cannot is one the person can be told about, not a reason to show nothing. */
function readable(candidate: unknown): { value: Record<string, unknown>; unreadableItemIds: string[] } {
  const answer = fields(candidate);
  const unreadableItemIds: string[] = [];
  const items = list(answer.items).flatMap((entry) => {
    const item = readNodeView(sceneItemSchema, entry);
    if (item.success) return [item.data];
    const itemId = (entry as { itemId?: unknown } | null)?.itemId;
    if (typeof itemId === "string") unreadableItemIds.push(itemId);
    return [];
  });
  const groups = list(answer.groups).flatMap((entry) => {
    const group = readNodeView(sceneGroupSchema, entry);
    return group.success ? [group.data] : [];
  });
  const conflicts = list(answer.conflicts).filter((entry) => sceneConflictSchema.safeParse(entry).success);
  return { value: { ...answer, items, groups, conflicts }, unreadableItemIds };
}

function readScene(candidate: unknown): { scene: SceneSnapshot } & WithUnreadable {
  const { value, unreadableItemIds } = readable(candidate);
  return { scene: answered(readNodeView(sceneSnapshotSchema, value)), unreadableItemIds };
}

function readDelta(candidate: unknown): { delta: SceneDelta } & WithUnreadable {
  const { value, unreadableItemIds } = readable(candidate);
  const delta = answered(readNodeView(sceneDeltaSchema, value));
  // An item that changed into something unreadable must not go on being shown as it was.
  const gone = unreadableItemIds.flatMap((itemId) => {
    const known = sceneItemIdSchema.safeParse(itemId);
    return known.success ? [known.data] : [];
  });
  return { delta: { ...delta, removedItemIds: [...delta.removedItemIds, ...gone] }, unreadableItemIds };
}

/** The answer to a write, with its delta read like any other. `null` stays `null`. */
function withDelta(candidate: unknown): { value: Record<string, unknown> } & WithUnreadable {
  const answer = fields(candidate);
  if (answer.delta === null) return { value: answer, unreadableItemIds: [] };
  const { delta, unreadableItemIds } = readDelta(answer.delta);
  return { value: { ...answer, delta }, unreadableItemIds };
}

const scenePath = (sceneId: string): string => `/workspace/scenes/${encodeURIComponent(sceneId)}`;
const viewPath = (sceneId: string, clientId: string): string => `${scenePath(sceneId)}/views/${encodeURIComponent(clientId)}`;
const referencePath = (handle: string): string => `/workspace/references/${encodeURIComponent(handle)}`;

export function createWorkspaceApi(request: WorkspaceRequest): WorkspaceApi {
  return {
    async open() {
      const answer = fields(await request("GET", "/workspace"));
      return { workspace: answered(readNodeView(workspaceSchema, answer.workspace)), ...readScene(answer.scene) };
    },
    async snapshot(sceneId) {
      return readScene(await request("GET", scenePath(sceneId)));
    },
    async changes(sceneId, after) {
      return readDelta(await request("GET", `${scenePath(sceneId)}/changes?after=${encodeURIComponent(after)}`));
    },
    async contents(sceneId) {
      const answer = fields(await request("GET", `${scenePath(sceneId)}/contents`));
      const items = list(answer.items).flatMap((entry) => {
        const contents = readNodeView(sceneItemContentsSchema, entry);
        return contents.success ? [contents.data] : [];
      });
      return answered(readNodeView(sceneContentsResponseSchema, { ...answer, items }));
    },
    async apply(sceneId, body) {
      const { value, unreadableItemIds } = withDelta(await request("POST", `${scenePath(sceneId)}/commands`, body));
      return { ...answered(readNodeView(sceneCommandResponseSchema, value)), unreadableItemIds };
    },
    async resolve(sceneId, conflictId, body) {
      const path = `${scenePath(sceneId)}/conflicts/${encodeURIComponent(conflictId)}/resolve`;
      const { value, unreadableItemIds } = withDelta(await request("POST", path, body));
      return { ...answered(readNodeView(sceneResolutionResponseSchema, value)), unreadableItemIds };
    },
    async view(sceneId, clientId) {
      return answered(readNodeView(sceneViewResponseSchema, await request("GET", viewPath(sceneId, clientId))));
    },
    async saveView(sceneId, clientId, view, init) {
      return answered(readNodeView(sceneViewResponseSchema, await request("PUT", viewPath(sceneId, clientId), view, init)));
    },
    references: {
      async point(body) {
        return answered(readNodeView(resourceReferenceResponseSchema, await request("POST", "/workspace/references", body)));
      },
      async check(use) {
        return answered(readNodeView(resourceReferenceResponseSchema, await request("POST", "/workspace/references/check", use)));
      },
      async kept() {
        const { references } = fields(await request("GET", "/workspace/references"));
        return list(references).flatMap((entry) => {
          const reference = resourceReferenceSchema.safeParse(entry);
          return reference.success ? [reference.data] : [];
        });
      },
      async keep(handle) {
        return answered(readNodeView(resourceReferenceResponseSchema, await request("POST", `${referencePath(handle)}/keep`)));
      },
      async revoke(handle) {
        await request("DELETE", referencePath(handle));
      },
    },
  };
}
