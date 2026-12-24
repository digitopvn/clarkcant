import { z } from "zod";

import {
  type SceneConflictId,
  type SceneItemId,
  artifactIdSchema,
  commandIdSchema,
  conversationIdSchema,
  digestSchema,
  instanceIdSchema,
  instantSchema,
  nodeIdSchema,
  runIdSchema,
  sceneConflictIdSchema,
  sceneGroupIdSchema,
  sceneIdSchema,
  sceneItemIdSchema,
  sequenceSchema,
  taskIdSchema,
  workspaceClientIdSchema,
  workspaceIdSchema,
} from "./primitives.ts";

/**
 * A person's workspace, its scenes, and the commands that change them.
 *
 * A scene is an arrangement of things that live elsewhere. An item names a conversation, a task, a widget or an
 * artifact by its stable id and the node that holds it, and carries only what belongs to the arrangement: where it is,
 * how large, in what order, in which group, and the words a person wrote on it. Nothing here copies the state of the
 * thing it shows, so taking an item off a scene, reopening it or replaying a scene's changes cannot cancel, start or
 * repeat any work.
 *
 * Two kinds of state are kept apart. What is on a scene is shared by every screen that opens it, and changes only
 * through `SceneCommand`. Where one screen is looking (`SceneViewState`) belongs to that screen and never travels with
 * the scene.
 *
 * The rules these shapes obey — what counts as a stale edit, what merges, what becomes a conflict — are pure functions
 * in `workspace-scene.ts`, which the node and every client run alike.
 */

export const WORKSPACE_LIMITS = {
  itemsPerScene: 300,
  groupsPerScene: 100,
  openConflictsPerScene: 100,
  /** How many screens may each hold a draft in one conflict. */
  draftsPerConflict: 16,
  titleMaxChars: 200,
  noteMaxChars: 8_000,
  commandsPerRequest: 50,
  /** The body of one request. Any single command fits; a client with a long queue sends it in several. */
  requestBytes: 512 * 1024,
  /** How many screens a scene keeps a view for; the one used longest ago is forgotten first. */
  viewsPerScene: 32,
  /**
   * How far back a scene's changes can be replayed: the newest this many commands, none older than this many days.
   * A client that was away for longer takes a fresh snapshot instead.
   */
  retainedCommands: 5_000,
  retainedDays: 30,
} as const;

/* ------------------------------------------------------------------ *
 * A place in a scene's history
 * ------------------------------------------------------------------ */

/**
 * One moment in a scene's history: the revision, and a digest of everything that led to it.
 *
 * The number alone cannot say which history it belongs to. A node restored from a backup counts on from there and gives
 * the same numbers again to other changes, so a client still holding one of them would be told nothing had happened, and
 * would write over what it was never shown. Two cursors are equal only when all that came before them is.
 *
 * A client gets one from the node, keeps it and hands it back as it was. It never makes one up or compares two: only the
 * node can say whether its scene has been there. The revision is for people to look at.
 */
export const sceneCursorSchema = z.string().regex(/^(?:0|[1-9]\d{0,14})\.[0-9a-f]{32}$/).brand<"SceneCursor">();
export type SceneCursor = z.infer<typeof sceneCursorSchema>;

export const sceneCursor = (revision: number, stamp: string): SceneCursor => sceneCursorSchema.parse(`${String(revision)}.${stamp}`);
export const revisionOfCursor = (cursor: SceneCursor): number => Number(cursor.slice(0, cursor.indexOf(".")));
/** The empty scene every history starts from. As the base of an edit it says that nothing has been seen. */
export const SCENE_ORIGIN = sceneCursor(0, "0".repeat(32));

/* ------------------------------------------------------------------ *
 * Workspace
 * ------------------------------------------------------------------ */

/**
 * A workspace has exactly one home node, which owns its scenes and is the only one that orders their changes. Another
 * node may show the workspace; it never writes it.
 */
export const workspaceSchema = z.strictObject({
  v: z.literal(1),
  workspaceId: workspaceIdSchema,
  homeNodeId: nodeIdSchema,
  defaultSceneId: sceneIdSchema,
  createdAt: instantSchema,
});
export type Workspace = z.infer<typeof workspaceSchema>;

/* ------------------------------------------------------------------ *
 * Items and groups
 * ------------------------------------------------------------------ */

/**
 * What an item shows. Every target but a note names the node that holds it, so two nodes that each hold something by
 * the same name are never confused.
 */
export const sceneTargetSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("conversation"), nodeId: nodeIdSchema, conversationId: conversationIdSchema }),
  z.strictObject({ kind: z.literal("task"), nodeId: nodeIdSchema, taskId: taskIdSchema, runId: runIdSchema.optional() }),
  /** A piece of work running in the background, by the id the work list shows. */
  z.strictObject({ kind: z.literal("background-work"), nodeId: nodeIdSchema, workId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }),
  z.strictObject({
    kind: z.literal("widget"),
    nodeId: nodeIdSchema,
    instanceId: instanceIdSchema,
    /** Where the widget is shown and where its actions are sent. */
    conversationId: conversationIdSchema,
  }),
  z.strictObject({
    kind: z.literal("artifact"),
    nodeId: nodeIdSchema,
    artifactId: artifactIdSchema,
    /** The exact bytes: a later version of the artifact is a different target. */
    revision: digestSchema,
  }),
  /** The item is its own content: the text is the item's `note`. */
  z.strictObject({ kind: z.literal("note") }),
]);
export type SceneTarget = z.infer<typeof sceneTargetSchema>;
export type SceneTargetKind = SceneTarget["kind"];

/** Scene units, not pixels: the zoom of one screen turns them into pixels on that screen. */
const coordinate = z.number().min(-1_000_000).max(1_000_000);
const extent = z.number().min(1).max(20_000);
export const scenePointSchema = z.strictObject({ x: coordinate, y: coordinate });
export type ScenePoint = z.infer<typeof scenePointSchema>;
export const sceneSizeSchema = z.strictObject({ width: extent, height: extent });
export type SceneSize = z.infer<typeof sceneSizeSchema>;

/** C0 and DEL, except the tab and line feed a note may hold. */
function hasControl(value: string, multiline: boolean): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0x7f || (code < 0x20 && !(multiline && (code === 0x0a || code === 0x09)))) return true;
  }
  return false;
}
/** One line. `null`, where it is allowed, means "show the name of the thing itself". */
export const sceneTitleSchema = z
  .string()
  .min(1)
  .max(WORKSPACE_LIMITS.titleMaxChars)
  .refine((value) => !hasControl(value, false), { error: "must be one line without control characters" });
export const sceneNoteSchema = z
  .string()
  .min(1)
  .max(WORKSPACE_LIMITS.noteMaxChars)
  .refine((value) => !hasControl(value, true), { error: "must not contain control characters" });

/** The parts of an item that change independently. Two edits meet only when they name the same part. */
export const sceneItemFieldSchema = z.enum(["title", "note", "position", "size", "order", "group", "pinned"]);
export type SceneItemField = z.infer<typeof sceneItemFieldSchema>;

export const sceneItemSchema = z.strictObject({
  itemId: sceneItemIdSchema,
  target: sceneTargetSchema,
  title: sceneTitleSchema.nullable(),
  note: sceneNoteSchema.nullable(),
  position: scenePointSchema,
  size: sceneSizeSchema,
  /** Higher is nearer. Unique within a scene; the gaps mean nothing. */
  z: z.int(),
  groupId: sceneGroupIdSchema.nullable(),
  /** Pinned: a layout leaves this item where it is. */
  pinned: z.boolean(),
  /** The scene revision that last changed anything about this item. */
  revision: sequenceSchema,
  /** The scene revision that last changed each part, which is what decides whether an edit to that part is stale. */
  fieldRevisions: z.strictObject({
    title: sequenceSchema,
    note: sequenceSchema,
    position: sequenceSchema,
    size: sequenceSchema,
    order: sequenceSchema,
    group: sequenceSchema,
    pinned: sequenceSchema,
  }),
  createdAt: instantSchema,
  updatedAt: instantSchema,
});
export type SceneItem = z.infer<typeof sceneItemSchema>;

/** A group exists for as long as an item is in it. */
export const sceneGroupSchema = z.strictObject({
  groupId: sceneGroupIdSchema,
  title: sceneTitleSchema.nullable(),
  revision: sequenceSchema,
  titleRevision: sequenceSchema,
});
export type SceneGroup = z.infer<typeof sceneGroupSchema>;

/* ------------------------------------------------------------------ *
 * Commands
 * ------------------------------------------------------------------ */

/** Chosen by the client. Short enough that the id of a conflict can be derived from it. */
export const sceneCommandIdSchema = commandIdSchema.refine((value) => value.length <= 100, {
  error: "must be at most 100 characters",
});

export const sceneOrderChangeSchema = z.enum(["front", "back", "forward", "backward"]);
export type SceneOrderChange = z.infer<typeof sceneOrderChangeSchema>;

const itemIds = z.array(sceneItemIdSchema).min(1).max(WORKSPACE_LIMITS.itemsPerScene);

/**
 * What every command carries.
 *
 * `commandId` makes a command happen once: sent again, it answers with its first outcome and changes nothing.
 * `base` is the scene the person was looking at when they made the edit. A part of an item is stale for the command when
 * it changed after that, so one cursor protects every part the command touches. When the node cannot find it in the
 * history it keeps, every part is stale: the edit then asks where it differs, and never overwrites.
 */
const envelope = { v: z.literal(1), commandId: sceneCommandIdSchema, base: sceneCursorSchema } as const;

export const sceneCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...envelope,
    type: z.literal("item.add"),
    itemId: sceneItemIdSchema,
    target: sceneTargetSchema,
    position: scenePointSchema,
    size: sceneSizeSchema,
    title: sceneTitleSchema.optional(),
    note: sceneNoteSchema.optional(),
    /** Puts back something taken off, under the id it had, so that whatever names it goes on naming it. */
    again: z.literal(true).optional(),
  }),
  z.strictObject({ ...envelope, type: z.literal("item.move"), itemId: sceneItemIdSchema, position: scenePointSchema }),
  z.strictObject({ ...envelope, type: z.literal("item.resize"), itemId: sceneItemIdSchema, size: sceneSizeSchema }),
  z.strictObject({ ...envelope, type: z.literal("item.reorder"), itemId: sceneItemIdSchema, to: sceneOrderChangeSchema }),
  z.strictObject({ ...envelope, type: z.literal("item.pin"), itemId: sceneItemIdSchema, pinned: z.boolean() }),
  z.strictObject({ ...envelope, type: z.literal("item.rename"), itemId: sceneItemIdSchema, title: sceneTitleSchema.nullable() }),
  z.strictObject({ ...envelope, type: z.literal("note.edit"), itemId: sceneItemIdSchema, note: sceneNoteSchema.nullable() }),
  /** Takes the item off the scene. What it showed is untouched and keeps running. */
  z.strictObject({ ...envelope, type: z.literal("item.remove"), itemId: sceneItemIdSchema }),
  z.strictObject({
    ...envelope,
    type: z.literal("item.group"),
    /** New, or a group that already exists. */
    groupId: sceneGroupIdSchema,
    itemIds,
    /** Names a group this command creates. An existing group is renamed with `group.rename`. */
    title: sceneTitleSchema.optional(),
  }),
  z.strictObject({ ...envelope, type: z.literal("item.ungroup"), itemIds }),
  z.strictObject({ ...envelope, type: z.literal("group.rename"), groupId: sceneGroupIdSchema, title: sceneTitleSchema.nullable() }),
  /** Arranges many items at once. Pinned items, and any somebody has moved since, stay where they are. */
  z.strictObject({
    ...envelope,
    type: z.literal("layout.apply"),
    placements: z
      .array(
        z.strictObject({
          itemId: sceneItemIdSchema,
          position: scenePointSchema.optional(),
          size: sceneSizeSchema.optional(),
        }),
      )
      .min(1)
      .max(WORKSPACE_LIMITS.itemsPerScene),
  }),
  /** Puts back what the last layout moved. An item somebody has moved since stays where they put it. */
  z.strictObject({ ...envelope, type: z.literal("layout.undo"), layoutCommandId: sceneCommandIdSchema }),
]);
export type SceneCommand = z.infer<typeof sceneCommandSchema>;
export type SceneCommandType = SceneCommand["type"];

type WithoutEnvelope<T> = T extends unknown ? Omit<T, "v" | "commandId" | "base"> : never;
/** A command as the person means it, before a client gives it an id and a base. */
export type SceneEdit = WithoutEnvelope<SceneCommand>;

/** Why a command changed nothing. A client says what happened from the code; the message is for a log. */
export const sceneRejectionCodeSchema = z.enum([
  /** The same command id arrived before with different content. */
  "IDEMPOTENCY_KEY_REUSED",
  /** An addition made before the retained history begins, so whether it already happened can no longer be told. */
  "BASE_EXPIRED",
  "ITEM_EXISTS",
  "ITEM_UNKNOWN",
  "ITEM_REMOVED",
  "GROUP_UNKNOWN",
  /** The thing the item would show is not on the node it names, or is not this person's. */
  "TARGET_UNKNOWN",
  /** The target names a node this one is not paired with. */
  "TARGET_NODE_UNKNOWN",
  "SCENE_FULL",
  "CONFLICTS_FULL",
  "LAYOUT_NOT_UNDOABLE",
]);
export type SceneRejectionCode = z.infer<typeof sceneRejectionCodeSchema>;

/**
 * What became of one command.
 *
 * `applied` with `changed: false` is an edit that was already so. `conflict` means part or all of it met a newer edit
 * and is kept as a draft in the conflicts named; anything in it that met none was applied. `revision` and `cursor` are
 * where the scene stood once the command was dealt with.
 */
export const sceneCommandOutcomeSchema = z.discriminatedUnion("status", [
  z.strictObject({
    commandId: sceneCommandIdSchema,
    status: z.literal("applied"),
    revision: sequenceSchema,
    cursor: sceneCursorSchema,
    changed: z.boolean(),
    /** Items the command named and left alone: pinned, gone, or moved by somebody since. */
    skippedItemIds: z.array(sceneItemIdSchema),
  }),
  z.strictObject({
    commandId: sceneCommandIdSchema,
    status: z.literal("conflict"),
    revision: sequenceSchema,
    cursor: sceneCursorSchema,
    conflictIds: z.array(sceneConflictIdSchema).min(1),
    skippedItemIds: z.array(sceneItemIdSchema),
  }),
  z.strictObject({
    commandId: sceneCommandIdSchema,
    status: z.literal("rejected"),
    revision: sequenceSchema,
    cursor: sceneCursorSchema,
    code: sceneRejectionCodeSchema,
    message: z.string().max(300),
  }),
]);
export type SceneCommandOutcome = z.infer<typeof sceneCommandOutcomeSchema>;

/* ------------------------------------------------------------------ *
 * Conflicts
 * ------------------------------------------------------------------ */

const itemSubject = z.strictObject({
  kind: z.literal("item"),
  id: sceneItemIdSchema,
  /** The item's title when the conflict last changed: the only name left for an item that is gone. */
  title: sceneTitleSchema.nullable(),
  /** The item was taken off the scene. Choosing a draft puts it back. */
  removed: z.boolean(),
});
const groupSubject = z.strictObject({
  kind: z.literal("group"),
  id: sceneGroupIdSchema,
  title: sceneTitleSchema.nullable(),
  removed: z.boolean(),
});

function conflictOver<const F extends string, S extends z.ZodType, C extends z.ZodType, V extends z.ZodType>(
  field: F,
  subject: S,
  current: C,
  value: V,
) {
  return z.strictObject({
    conflictId: sceneConflictIdSchema,
    field: z.literal(field),
    subject,
    /** What the scene holds now. */
    current,
    /**
     * What was written instead, oldest first. One for each `clientId`, whose newer draft replaces its older one: two
     * pages or editors open at once need two ids, or the second takes the first one's words away.
     */
    drafts: z
      .array(
        z.strictObject({
          commandId: sceneCommandIdSchema,
          clientId: workspaceClientIdSchema,
          value,
          /** The revision it was judged against: 0 when nothing newer was known to have been seen. */
          baseRevision: sequenceSchema,
          at: instantSchema,
        }),
      )
      .min(1)
      .max(WORKSPACE_LIMITS.draftsPerConflict),
    /**
     * Changes whenever `current` or a draft does, and for a removal whenever the item's title, note or pin does. A
     * resolution names the one the person was shown.
     */
    revision: sequenceSchema,
    openedAt: instantSchema,
  });
}

/**
 * Two edits to the same part, one made without seeing the other. Both are kept: the scene goes on showing `current`,
 * and nothing is discarded until a person chooses. At most one is open for each part of each item or group.
 */
export const sceneConflictSchema = z.discriminatedUnion("field", [
  conflictOver("title", z.discriminatedUnion("kind", [itemSubject, groupSubject]), sceneTitleSchema.nullable(), sceneTitleSchema.nullable()),
  conflictOver("note", itemSubject, sceneNoteSchema.nullable(), sceneNoteSchema.nullable()),
  conflictOver("position", itemSubject, scenePointSchema, scenePointSchema),
  conflictOver("size", itemSubject, sceneSizeSchema, sceneSizeSchema),
  conflictOver("order", itemSubject, z.int(), sceneOrderChangeSchema),
  conflictOver("pinned", itemSubject, z.boolean(), z.boolean()),
  conflictOver(
    "group",
    itemSubject,
    sceneGroupIdSchema.nullable(),
    z.strictObject({ groupId: sceneGroupIdSchema, title: sceneTitleSchema.nullable() }).nullable(),
  ),
  /** Somebody took the item away without seeing what another person had just written on it. */
  conflictOver("removed", itemSubject, z.literal(false), z.literal(true)),
]);
export type SceneConflict = z.infer<typeof sceneConflictSchema>;
export type SceneConflictField = SceneConflict["field"];

export const sceneConflictChoiceSchema = z.discriminatedUnion("use", [
  /** Keep what the scene holds and let the drafts go. */
  z.strictObject({ use: z.literal("current") }),
  /** Apply one draft, named by the command that wrote it. */
  z.strictObject({ use: z.literal("draft"), commandId: sceneCommandIdSchema }),
  /** Write a third version, for a title or a note. */
  z.strictObject({ use: z.literal("text"), text: sceneNoteSchema }),
]);
export type SceneConflictChoice = z.infer<typeof sceneConflictChoiceSchema>;

export const sceneResolutionCodeSchema = z.enum([
  "IDEMPOTENCY_KEY_REUSED",
  "CONFLICT_UNKNOWN",
  "CONFLICT_ALREADY_RESOLVED",
  /** The conflict changed since the person was shown it. Show it again. */
  "CONFLICT_CHANGED",
  /** That choice does not fit this conflict: a draft it does not hold, or text for something that is not text. */
  "CHOICE_NOT_POSSIBLE",
  "SCENE_FULL",
]);
export type SceneResolutionCode = z.infer<typeof sceneResolutionCodeSchema>;

/* ------------------------------------------------------------------ *
 * Reading a scene
 * ------------------------------------------------------------------ */

/** The last layout, with what it moved, for as long as it can still be undone. */
export const sceneLayoutSchema = z.strictObject({
  commandId: sceneCommandIdSchema,
  clientId: workspaceClientIdSchema,
  revision: sequenceSchema,
  at: instantSchema,
  restores: z.array(
    z.strictObject({
      itemId: sceneItemIdSchema,
      position: scenePointSchema.optional(),
      size: sceneSizeSchema.optional(),
    }),
  ),
});
export type SceneLayout = z.infer<typeof sceneLayoutSchema>;

/** Everything on a scene at one revision. Changes are read from its `cursor`. */
export const sceneSnapshotSchema = z.strictObject({
  v: z.literal(1),
  sceneId: sceneIdSchema,
  workspaceId: workspaceIdSchema,
  revision: sequenceSchema,
  cursor: sceneCursorSchema,
  /** The oldest revision changes can still be read from. */
  retainedFrom: sequenceSchema,
  items: z.array(sceneItemSchema),
  groups: z.array(sceneGroupSchema),
  conflicts: z.array(sceneConflictSchema),
  lastLayout: sceneLayoutSchema.nullable(),
});
export type SceneSnapshot = z.infer<typeof sceneSnapshotSchema>;

/**
 * What differs between two revisions, as the state now rather than as the commands that made it. Applying one twice is
 * the same as applying it once, and there is nothing in it that could be run.
 */
export const sceneDeltaSchema = z.strictObject({
  v: z.literal(1),
  sceneId: sceneIdSchema,
  /** The cursor it was asked for. It brings a scene at exactly that cursor up to date, and no other. */
  from: sceneCursorSchema,
  revision: sequenceSchema,
  cursor: sceneCursorSchema,
  retainedFrom: sequenceSchema,
  items: z.array(sceneItemSchema),
  removedItemIds: z.array(sceneItemIdSchema),
  groups: z.array(sceneGroupSchema),
  removedGroupIds: z.array(sceneGroupIdSchema),
  conflicts: z.array(sceneConflictSchema),
  closedConflictIds: z.array(sceneConflictIdSchema),
  /** Absent when it did not change. */
  lastLayout: sceneLayoutSchema.nullable().optional(),
});
export type SceneDelta = z.infer<typeof sceneDeltaSchema>;

/* ------------------------------------------------------------------ *
 * What one screen is looking at
 * ------------------------------------------------------------------ */

/** Kept for each screen, the last write winning. Another screen never receives it. */
export const sceneViewStateSchema = z.strictObject({
  v: z.literal(1),
  /** The scene point at the middle of the screen. */
  camera: scenePointSchema,
  zoom: z.number().min(0.02).max(20),
  selection: z.array(sceneItemIdSchema).max(WORKSPACE_LIMITS.itemsPerScene),
  focusItemId: sceneItemIdSchema.nullable(),
  collapsedGroupIds: z.array(sceneGroupIdSchema).max(WORKSPACE_LIMITS.groupsPerScene),
});
export type SceneViewState = z.infer<typeof sceneViewStateSchema>;

export const DEFAULT_SCENE_VIEW: SceneViewState = Object.freeze({
  v: 1,
  camera: { x: 0, y: 0 },
  zoom: 1,
  selection: [],
  focusItemId: null,
  collapsedGroupIds: [],
});

/* ------------------------------------------------------------------ *
 * Requests and answers
 * ------------------------------------------------------------------ */

/** `GET /workspace` */
export const workspaceViewSchema = z.strictObject({ workspace: workspaceSchema, scene: sceneSnapshotSchema });
export type WorkspaceView = z.infer<typeof workspaceViewSchema>;

/** `POST /workspace/scenes/{sceneId}/commands`. Commands run in order, together, and each succeeds or fails alone. */
export const sceneCommandRequestSchema = z.strictObject({
  v: z.literal(1),
  clientId: workspaceClientIdSchema,
  /** The scene the client holds; the answer brings it up to date from there. */
  after: sceneCursorSchema,
  commands: z.array(sceneCommandSchema).min(1).max(WORKSPACE_LIMITS.commandsPerRequest),
});
export type SceneCommandRequest = z.infer<typeof sceneCommandRequestSchema>;

export const sceneCommandResponseSchema = z.strictObject({
  outcomes: z.array(sceneCommandOutcomeSchema),
  revision: sequenceSchema,
  /** `null` when `after` is not in the history kept here: take a fresh snapshot. */
  delta: sceneDeltaSchema.nullable(),
});
export type SceneCommandResponse = z.infer<typeof sceneCommandResponseSchema>;

/** `POST /workspace/scenes/{sceneId}/conflicts/{conflictId}/resolve` */
export const sceneResolutionRequestSchema = z.strictObject({
  v: z.literal(1),
  clientId: workspaceClientIdSchema,
  commandId: sceneCommandIdSchema,
  /**
   * The scene the conflict was shown on; the answer brings the client up to date from there. In another history the same
   * conflict and revision can hold other words, so a choice made there is refused.
   */
  after: sceneCursorSchema,
  /** The `revision` of the conflict the person was shown. */
  expectedRevision: sequenceSchema,
  choice: sceneConflictChoiceSchema,
});
export type SceneResolutionRequest = z.infer<typeof sceneResolutionRequestSchema>;

export const sceneResolutionResponseSchema = z.strictObject({
  conflictId: sceneConflictIdSchema,
  /** The revision the resolution made, and its cursor. */
  resolvedRevision: sequenceSchema,
  resolvedCursor: sceneCursorSchema,
  revision: sequenceSchema,
  delta: sceneDeltaSchema.nullable(),
});
export type SceneResolutionResponse = z.infer<typeof sceneResolutionResponseSchema>;

/** `GET` and `PUT /workspace/scenes/{sceneId}/views/{clientId}`. `savedAt` is `null` for a screen seen for the first time. */
export const sceneViewResponseSchema = z.strictObject({ view: sceneViewStateSchema, savedAt: instantSchema.nullable() });
export type SceneViewResponse = z.infer<typeof sceneViewResponseSchema>;

/** The id a conflict opened by a command gets, so a client that predicts it and the node that records it agree. */
export function sceneConflictIdFor(commandId: string, ordinal: number): SceneConflictId {
  const suffix = commandId.slice("cmd_".length);
  return sceneConflictIdSchema.parse(ordinal === 0 ? `sconf_${suffix}` : `sconf_${suffix}-${ordinal}`);
}

/** Every item a command names, so a node can load what it needs to judge it. */
export function sceneCommandItemIds(command: SceneCommand): SceneItemId[] {
  switch (command.type) {
    case "item.group":
    case "item.ungroup":
      return command.itemIds;
    case "layout.apply":
      return command.placements.map((placement) => placement.itemId);
    case "group.rename":
    case "layout.undo":
      return [];
    default:
      return [command.itemId];
  }
}
