import {
  SCENE_CONTENTS_LIMITS,
  sceneContentsResponseSchema,
  type ConversationId,
  type Instant,
  type SceneContentsResponse,
  type SceneItem,
  type SceneItemActivity,
  type SceneItemContents,
  type SceneItemLook,
  type SceneItemState,
  type SceneSnapshot,
  type SceneTarget,
  type SurfaceCompositionSpec,
  type TaskState,
  NOTE_ID,
} from "@clarkcant/contracts";
import { WIDGETS as CATALOG_WIDGETS } from "@clarkcant/data-canvas";
import {
  findCompositionByInstance,
  getArtifact,
  getBrokerArtifact,
  getConversation,
  getPeer,
  getTask,
  getTaskRoute,
  getWidgetInstance,
  getWorkRun,
  readWidgetGist,
  type Database,
  type WorkRunState,
} from "@clarkcant/storage";

import { knownMachineName } from "../machine-names.ts";
import { conversationTitles } from "../memory.ts";
import { BUILT_IN_RESOURCE_READERS } from "../resource-readers.ts";

/**
 * What each item on a scene is showing, read from this node's own records.
 *
 * A canvas draws a name and a line of content for most of what is on it and mounts only a few, so this answers for the
 * whole scene in one read. It resolves nothing live: no lease is taken, no frame is granted and no dataset is opened.
 */
export interface SceneContentsDeps {
  db: Database;
  nodeId: string;
  principalId: string;
  at: Instant;
  /**
   * Whether the package a widget runs from can run it here now. Left out where only names matter, and every widget this
   * node holds is then called ready.
   */
  packageState?: (definitionId: string) => { state: SceneItemState; about: string | null };
}

const LOOKS: Readonly<Record<string, SceneItemLook>> = {
  "canvas.overview@1": "app",
  "canvas.metrics@1": "table",
  "canvas.line@1": "chart",
  "canvas.bar@1": "chart",
  "canvas.donut@1": "chart",
  "canvas.area@1": "chart",
  "canvas.scatter@1": "chart",
  "canvas.table@1": "table",
  "canvas.calendar@1": "calendar",
  "canvas.image@1": "image",
  "canvas.carousel@1": "image",
  "canvas.gallery@1": "image",
  "canvas.youtube@1": "video",
  "canvas.video@1": "video",
  "canvas.audio@1": "audio",
  "canvas.document@1": "document",
  "canvas.form@1": "form",
  "canvas.choice@1": "form",
  "canvas.input@1": "form",
  "canvas.list@1": "list",
  "canvas.code@1": "code",
  "canvas.diff@1": "code",
  "canvas.file@1": "file",
  "canvas.timeline@1": "timeline",
  "canvas.map@1": "map",
  "canvas.board@1": "board",
  "canvas.diagram@1": "diagram",
  "canvas.tree@1": "diagram",
  "canvas.note@1": "note",
};
// The note is a built-in drawn by the host though it is not one of the widgets a layout is composed from.
const CATALOG_IDS: ReadonlySet<string> = new Set([...CATALOG_WIDGETS.map((definition) => definition.id), NOTE_ID]);

/** One line, bounded, cut between words where it can be. */
function line(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // eslint-disable-next-line no-control-regex -- the point is to take them out
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text === "" ? null : text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
/** What the tables of something are called and what their columns are, the tables first, each once. */
function headingsOf(composition: SurfaceCompositionSpec | undefined, props: Record<string, unknown>): Pick<SceneItemContents, "headings"> {
  const tables = composition?.data?.tables ?? [];
  const columns = Array.isArray(props.columns) ? props.columns : [];
  const written = [
    ...tables.map((table) => table.label),
    ...tables.flatMap((table) => table.columns.map((column) => column.label)),
    ...columns.map((column: unknown) => (typeof column === "object" && column !== null ? ((column as { label?: unknown }).label ?? (column as { title?: unknown }).title) : column)),
  ];
  const headings = [...new Set(written.flatMap((entry) => line(entry, SCENE_CONTENTS_LIMITS.headingMaxChars) ?? []))].slice(0, SCENE_CONTENTS_LIMITS.headings);
  return headings.length === 0 ? {} : { headings };
}
const nameOf = (value: unknown) => line(value, SCENE_CONTENTS_LIMITS.nameMaxChars);
const summaryOf = (value: unknown) => line(value, SCENE_CONTENTS_LIMITS.summaryMaxChars);

function artifactLook(mimeType: string): SceneItemLook {
  const [family = ""] = mimeType.split("/");
  if (family === "image" || family === "video" || family === "audio") return family;
  return family === "text" || mimeType === "application/pdf" ? "document" : "file";
}

const TASK_ACTIVITY: Readonly<Record<TaskState, SceneItemActivity>> = {
  queued: "queued",
  resolving: "running",
  waiting_input: "waiting",
  waiting_capability: "waiting",
  waiting_approval: "waiting",
  dispatched: "running",
  running: "running",
  pause_requested: "running",
  paused: "paused",
  cancel_requested: "running",
  verifying: "running",
  succeeded: "done",
  failed: "failed",
  cancelled: "stopped",
  uncertain: "unsure",
  reconciling: "unsure",
};
const WORK_ACTIVITY: Readonly<Record<WorkRunState, SceneItemActivity>> = {
  queued: "queued", running: "running", done: "done", failed: "failed", stopped: "stopped", interrupted: "interrupted",
};

/** One reading of a scene. `titleOf` is what the conversation picker calls a conversation, read once for each. */
interface Reading extends SceneContentsDeps {
  titleOf: (conversationId: string) => string | undefined;
}

type Described = Omit<SceneItemContents, "itemId">;
const gone = (look: SceneItemLook, changedAt: Instant, state: SceneItemState = "missing"): Described => ({
  look, state, name: null, summary: null, definitionId: null, live: false, activity: null, conversationId: null, conversationTitle: null, changedAt,
});

/** The other computer something is on, by the name the person knows it by; nothing for this one or one it never met. */
function computerOf({ db, nodeId }: Reading, on: string | undefined): Pick<SceneItemContents, "computer"> {
  const computer = on === undefined || on === nodeId ? null : nameOf(knownMachineName(getPeer(db, on)));
  return computer === null ? {} : { computer };
}

/** Where a task is worked on: where it runs, or where it was handed to before that computer has said it started. */
function workplaceOf(db: Database, task: { taskId: string; executionNodeId?: string | undefined }): string | undefined {
  if (task.executionNodeId !== undefined) return task.executionNodeId;
  const route = getTaskRoute(db, task.taskId);
  return route?.role === "home" ? route.nodeId : undefined;
}

/** The conversation something came from, or none when it has gone since. */
function conversationOf({ db, titleOf }: Reading, conversationId: string | undefined): Pick<SceneItemContents, "conversationId" | "conversationTitle"> {
  const found = conversationId === undefined ? undefined : getConversation(db, conversationId);
  return found === undefined ? { conversationId: null, conversationTitle: null } : { conversationId: found.conversationId as ConversationId, conversationTitle: nameOf(titleOf(found.conversationId)) };
}

function describeWidget(deps: Reading, target: Extract<SceneTarget, { kind: "widget" }>, since: Instant): Described {
  const { db } = deps;
  const instance = getWidgetInstance(db, target.instanceId);
  if (instance?.ownerPrincipalId !== deps.principalId) return gone("app", since);
  const definitionId = instance.definitionRef.id;
  const composition = findCompositionByInstance(db, target.instanceId, deps.principalId);
  const composed = composition !== undefined;
  const drawnHere = composed || CATALOG_IDS.has(definitionId);
  // The host's own names all begin the same way: one that is not in this catalogue belongs to a newer version of it.
  const packaged = drawnHere
    ? { state: "ready" as const, about: null }
    : definitionId.startsWith("canvas.")
      ? { state: "incompatible" as const, about: null }
      : (deps.packageState?.(definitionId) ?? { state: "ready" as const, about: null });
  const gist = readWidgetGist(db, target.instanceId);
  const { props } = instance;
  const name = nameOf(props.title) ?? nameOf(props.label) ?? nameOf(props.name) ?? nameOf(props.caption);
  const summary = summaryOf(gist?.text) ?? summaryOf(props.alt) ?? summaryOf(props.text) ?? summaryOf(props.summary) ?? summaryOf(packaged.about);
  return {
    look: composed ? "app" : (LOOKS[definitionId] ?? (drawnHere ? "card" : "app")),
    state: packaged.state,
    name,
    summary,
    ...headingsOf(composition, props),
    definitionId,
    live: packaged.state === "ready" && (composed || !drawnHere),
    activity: null,
    ...conversationOf(deps, target.conversationId),
    changedAt: gist?.changedAt ?? since,
  };
}

function describe(deps: Reading, item: SceneItem): Described {
  const { db, principalId, at } = deps;
  const { target } = item;
  const bare = { definitionId: null, live: false, activity: null, conversationId: null, conversationTitle: null, state: "ready" as const };
  if (target.kind === "note") return { ...bare, look: "note", name: null, summary: summaryOf(item.note), changedAt: item.updatedAt };
  if (target.nodeId !== deps.nodeId) {
    const look: SceneItemLook = { widget: "app", artifact: "file", conversation: "conversation", task: "task", "background-work": "work" }[target.kind] as SceneItemLook;
    return { ...gone(look, item.updatedAt, "elsewhere"), ...computerOf(deps, target.nodeId) };
  }
  switch (target.kind) {
    case "widget":
      return describeWidget(deps, target, item.updatedAt);
    case "conversation": {
      const found = getConversation(db, target.conversationId);
      if (found === undefined) return gone("conversation", item.updatedAt);
      return { ...bare, look: "conversation", name: nameOf(deps.titleOf(target.conversationId)), summary: null, conversationId: target.conversationId, changedAt: found.updatedAt as Instant };
    }
    case "task": {
      const found = getTask(db, target.taskId);
      if (found === undefined) return gone("task", item.updatedAt);
      return { ...bare, look: "task", name: nameOf(found.goal), summary: summaryOf(found.parkedReason), activity: TASK_ACTIVITY[found.state], ...computerOf(deps, workplaceOf(db, found)), ...conversationOf(deps, found.conversationId), changedAt: found.updatedAt };
    }
    case "background-work": {
      const found = getWorkRun(db, target.workId);
      if (found === undefined) return gone("work", item.updatedAt);
      return { ...bare, look: "work", name: nameOf(found.title), summary: summaryOf(found.requestText), activity: WORK_ACTIVITY[found.state], ...conversationOf(deps, found.conversationId), changedAt: found.endedAt ?? found.startedAt };
    }
    case "artifact": {
      const held = BUILT_IN_RESOURCE_READERS.artifact?.({ db, resourceId: target.artifactId, principalId, at });
      const found = getArtifact(db, target.artifactId);
      if (held?.revision !== target.revision || !held.operations.includes("view") || found === undefined) return gone("file", item.updatedAt);
      return { ...bare, look: artifactLook(found.mimeType), name: nameOf(getBrokerArtifact(db, target.artifactId)?.name), summary: null, changedAt: found.createdAt as Instant };
    }
  }
}

export function sceneContentsOf(deps: SceneContentsDeps, scene: SceneSnapshot): SceneContentsResponse {
  const { packageState } = deps;
  const asked = new Map<string, ReturnType<NonNullable<typeof packageState>>>();
  const titleOf = conversationTitles(deps.db);
  const once: Reading =
    packageState === undefined
      ? { ...deps, titleOf }
      : {
          ...deps,
          titleOf,
          // Reading what is installed walks the package folders, and thirty items are often two or three widgets.
          packageState: (definitionId) => {
            const known = asked.get(definitionId) ?? packageState(definitionId);
            asked.set(definitionId, known);
            return known;
          },
        };
  return sceneContentsResponseSchema.parse({
    v: 1,
    sceneId: scene.sceneId,
    revision: scene.revision,
    items: scene.items.map((item) => ({ itemId: item.itemId, ...describe(once, item) })),
  } satisfies SceneContentsResponse);
}
