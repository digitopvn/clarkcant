import { randomBytes } from "node:crypto";

import {
  DEFAULT_SCENE_VIEW,
  SCENE_ORIGIN,
  WORKSPACE_LIMITS,
  applySceneCommand,
  resolveSceneConflict,
  revisionMadeBy,
  revisionOfCursor,
  sceneCommandItemIds,
  sceneCursor,
  sceneSnapshotOf,
  type Instant,
  type SceneCommand,
  type SceneCommandOutcome,
  type SceneConflict,
  type SceneConflictChoice,
  type SceneConflictId,
  type SceneCursor,
  type SceneDelta,
  type SceneEditContext,
  type SceneGroup,
  type SceneGroupId,
  type SceneId,
  type SceneItem,
  type SceneItemId,
  type SceneLayout,
  type SceneResolutionCode,
  type SceneSnapshot,
  type SceneState,
  type SceneViewState,
  type Workspace,
  type WorkspaceClientId,
  type WorkspaceId,
} from "@clarkcant/contracts";

import { type Database, allRows, oneRow, parseJson, toJson, transaction } from "../db.ts";
import { asJsonValue, payloadDigest } from "./json.ts";

/**
 * Workspaces and scenes on their home node.
 *
 * The rules are the shared ones in `packages/contracts/src/workspace-scene.ts`; this file loads what they need, writes
 * back what they touched, and keeps the log that makes a command id answer the same way twice. All of one request is
 * one transaction. Only rows of the scene are ever written: nothing here can reach a task, a message or a widget.
 *
 * Every read and write names the owner, so another principal's scene answers exactly as one that does not exist.
 */

export interface SceneScope {
  sceneId: string;
  ownerPrincipalId: string;
}

/** The scene cannot be written here: it does not exist for this principal, or another node is its home. */
export type SceneRefusal =
  | { ok: false; code: "SCENE_UNKNOWN" }
  | { ok: false; code: "AUTHORITY_HELD_ELSEWHERE"; homeNodeId: string };

interface SceneRow {
  scene_id: string;
  workspace_id: string;
  home_node_id: string;
  revision: number;
  retained_from: number;
  last_layout: string | null;
  last_layout_revision: number;
}

/* ------------------------------------------------------------------ *
 * Workspaces
 * ------------------------------------------------------------------ */

function defaultWorkspace(db: Database, homeNodeId: string, ownerPrincipalId: string): Workspace | undefined {
  const row = oneRow<{ workspace_id: string; home_node_id: string; default_scene_id: string; created_at: string }>(
    db,
    `SELECT workspace_id, home_node_id, default_scene_id, created_at FROM workspaces
      WHERE home_node_id = ? AND owner_principal_id = ? AND is_default = 1`,
    homeNodeId,
    ownerPrincipalId,
  );
  if (row === undefined) return undefined;
  return {
    v: 1,
    workspaceId: row.workspace_id as WorkspaceId,
    homeNodeId: row.home_node_id as Workspace["homeNodeId"],
    defaultSceneId: row.default_scene_id as SceneId,
    createdAt: row.created_at as Instant,
  };
}

/** The person's workspace on this node, made with one empty scene the first time anything asks for it. */
export function ensureDefaultWorkspace(
  db: Database,
  input: { homeNodeId: string; ownerPrincipalId: string; workspaceId: string; sceneId: string; at: Instant },
): Workspace {
  const existing = defaultWorkspace(db, input.homeNodeId, input.ownerPrincipalId);
  if (existing !== undefined) return existing;
  return transaction(db, () => {
    db.prepare(
      `INSERT INTO workspaces (workspace_id, home_node_id, owner_principal_id, is_default, default_scene_id, created_at)
       VALUES (?, ?, ?, 1, ?, ?)`,
    ).run(input.workspaceId, input.homeNodeId, input.ownerPrincipalId, input.sceneId, input.at);
    db.prepare("INSERT INTO workspace_scenes (scene_id, workspace_id, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run(input.sceneId, input.workspaceId, input.at, input.at);
    const made = defaultWorkspace(db, input.homeNodeId, input.ownerPrincipalId);
    if (made === undefined) throw new Error("the default workspace was not stored");
    return made;
  });
}

/* ------------------------------------------------------------------ *
 * Which history a revision belongs to
 * ------------------------------------------------------------------ */

function cursorAt(db: Database, sceneId: string, revision: number): SceneCursor | undefined {
  if (revision === 0) return SCENE_ORIGIN;
  const row = oneRow<{ stamp: string }>(db, "SELECT stamp FROM scene_revisions WHERE scene_id = ? AND revision = ?", sceneId, revision);
  return row === undefined ? undefined : sceneCursor(revision, row.stamp);
}

/**
 * Where the scene stands now.
 *
 * Nothing says what led there when a build from before the histories opened this database again and changed the scene.
 * What it wrote stands, and the scene gets a mark of its own from here on, as every scene did when the histories began.
 */
function headCursor(db: Database, row: SceneRow): SceneCursor {
  const known = cursorAt(db, row.scene_id, row.revision);
  if (known !== undefined) return known;
  const cursor = sceneCursor(row.revision, randomBytes(16).toString("hex"));
  recordCursor(db, row.scene_id, cursor);
  return cursor;
}

function recordCursor(db: Database, sceneId: string, cursor: SceneCursor): void {
  db.prepare("INSERT INTO scene_revisions (scene_id, revision, stamp) VALUES (?, ?, ?)")
    .run(sceneId, revisionOfCursor(cursor), cursor.slice(cursor.indexOf(".") + 1));
}

/** The revision a cursor names, if this scene was there and its changes since are kept. */
function heldRevision(db: Database, row: SceneRow, cursor: SceneCursor): number | undefined {
  const revision = revisionOfCursor(cursor);
  return revision >= row.retained_from && cursorAt(db, row.scene_id, revision) === cursor ? revision : undefined;
}

/**
 * Write down what a new revision came from: the one before it and the command that made it. So a cursor stands for
 * everything up to it, and two histories that part never share one again, whatever numbers and command ids they share.
 */
function recordRevision(
  db: Database,
  made: { sceneId: string; before: SceneCursor; revision: number; commandId: string; digest: string; at: Instant },
): SceneCursor {
  const { sceneId, before, revision, commandId, digest, at } = made;
  const cursor = sceneCursor(revision, payloadDigest({ before, commandId, digest, at }).slice("sha256:".length, "sha256:".length + 32));
  recordCursor(db, sceneId, cursor);
  return cursor;
}

/* ------------------------------------------------------------------ *
 * Loading a scene
 * ------------------------------------------------------------------ */

function sceneRow(db: Database, scope: SceneScope): SceneRow | undefined {
  return oneRow<SceneRow>(
    db,
    `SELECT s.scene_id, s.workspace_id, w.home_node_id, s.revision, s.retained_from, s.last_layout, s.last_layout_revision
       FROM workspace_scenes s JOIN workspaces w ON w.workspace_id = s.workspace_id
      WHERE s.scene_id = ? AND w.owner_principal_id = ?`,
    scope.sceneId,
    scope.ownerPrincipalId,
  );
}

function byId<T>(entries: readonly T[], id: (entry: T) => string): Map<string, T> {
  return new Map(entries.map((entry) => [id(entry), entry]));
}

/** Everything on the scene now. What has left it is loaded only where a command could name it. */
function loadState(db: Database, row: SceneRow, wanted: { itemIds?: Iterable<string>; conflictId?: string } = {}): SceneState {
  const items = allRows<{ document: string }>(
    db,
    "SELECT document FROM scene_items WHERE scene_id = ? AND removed_revision IS NULL",
    row.scene_id,
  ).map((entry) => parseJson<SceneItem>(entry.document, "scene_items.document"));
  const groups = allRows<{ document: string }>(
    db,
    "SELECT document FROM scene_groups WHERE scene_id = ? AND document IS NOT NULL ORDER BY rowid",
    row.scene_id,
  ).map((entry) => parseJson<SceneGroup>(entry.document, "scene_groups.document"));
  const conflicts = allRows<{ document: string }>(
    db,
    "SELECT document FROM scene_conflicts WHERE scene_id = ? AND closed_revision IS NULL ORDER BY rowid",
    row.scene_id,
  ).map((entry) => parseJson<SceneConflict>(entry.document, "scene_conflicts.document"));

  const removedItems = new Map<string, { item: SceneItem; revision: number }>();
  const mayBeGone = new Set([...(wanted.itemIds ?? []), ...conflicts.map((conflict) => conflict.subject.id)]);
  const findRemoved = db.prepare(
    "SELECT document, removed_revision FROM scene_items WHERE scene_id = ? AND item_id = ? AND removed_revision IS NOT NULL",
  );
  for (const itemId of mayBeGone) {
    const found = findRemoved.get(row.scene_id, itemId) as { document: string; removed_revision: number } | undefined;
    if (found === undefined) continue;
    removedItems.set(itemId, { item: parseJson<SceneItem>(found.document, "scene_items.document"), revision: found.removed_revision });
  }

  const closed =
    wanted.conflictId === undefined
      ? undefined
      : oneRow<{ document: string; closed_revision: number }>(
          db,
          "SELECT document, closed_revision FROM scene_conflicts WHERE scene_id = ? AND conflict_id = ? AND closed_revision IS NOT NULL",
          row.scene_id,
          wanted.conflictId,
        );
  return {
    revision: row.revision,
    retainedFrom: row.retained_from,
    items: byId(items, (item) => item.itemId),
    groups: byId(groups, (group) => group.groupId),
    conflicts: byId(conflicts, (conflict) => conflict.conflictId),
    lastLayout: row.last_layout === null ? null : parseJson<SceneLayout>(row.last_layout, "workspace_scenes.last_layout"),
    lastLayoutRevision: row.last_layout_revision,
    removedItems,
    removedGroups: new Map(),
    closedConflicts:
      closed === undefined || wanted.conflictId === undefined
        ? new Map()
        : new Map([
            [wanted.conflictId, { conflict: parseJson<SceneConflict>(closed.document, "scene_conflicts.document"), revision: closed.closed_revision }],
          ]),
  };
}

export function readSceneSnapshot(db: Database, scope: SceneScope): SceneSnapshot | undefined {
  const row = sceneRow(db, scope);
  if (row === undefined) return undefined;
  return sceneSnapshotOf(loadState(db, row), {
    sceneId: row.scene_id as SceneId,
    workspaceId: row.workspace_id as WorkspaceId,
    cursor: headCursor(db, row),
  });
}

/* ------------------------------------------------------------------ *
 * Changes since a cursor
 * ------------------------------------------------------------------ */

export type SceneChanges =
  | { ok: true; delta: SceneDelta }
  | { ok: false; code: "SCENE_UNKNOWN" }
  /** Older than the changes kept here, or of a history this scene has not had. Only a snapshot can help. */
  | { ok: false; code: "CURSOR_EXPIRED"; revision: number; retainedFrom: number };

/**
 * What is different from `after`, read from the rows as they are now.
 *
 * It is state, not a list of commands, so whoever applies it can only arrive at what the scene holds: nothing in it can
 * be run, however often it is read.
 */
export function readSceneChanges(db: Database, scope: SceneScope & { after: SceneCursor }): SceneChanges {
  const row = sceneRow(db, scope);
  if (row === undefined) return { ok: false, code: "SCENE_UNKNOWN" };
  const after = heldRevision(db, row, scope.after);
  if (after === undefined) {
    return { ok: false, code: "CURSOR_EXPIRED", revision: row.revision, retainedFrom: row.retained_from };
  }
  const items = allRows<{ item_id: string; document: string; removed_revision: number | null }>(
    db,
    "SELECT item_id, document, removed_revision FROM scene_items WHERE scene_id = ? AND COALESCE(removed_revision, revision) > ?",
    row.scene_id,
    after,
  );
  const groups = allRows<{ group_id: string; document: string | null }>(
    db,
    "SELECT group_id, document FROM scene_groups WHERE scene_id = ? AND revision > ? ORDER BY rowid",
    row.scene_id,
    after,
  );
  const conflicts = allRows<{ conflict_id: string; document: string; closed_revision: number | null }>(
    db,
    "SELECT conflict_id, document, closed_revision FROM scene_conflicts WHERE scene_id = ? AND COALESCE(closed_revision, revision) > ? ORDER BY rowid",
    row.scene_id,
    after,
  );
  return {
    ok: true,
    delta: {
      v: 1,
      sceneId: row.scene_id as SceneId,
      from: scope.after,
      revision: row.revision,
      cursor: headCursor(db, row),
      retainedFrom: row.retained_from,
      items: items
        .filter((entry) => entry.removed_revision === null)
        .map((entry) => parseJson<SceneItem>(entry.document, "scene_items.document")),
      removedItemIds: items.filter((entry) => entry.removed_revision !== null).map((entry) => entry.item_id as SceneItemId),
      groups: groups.flatMap((entry) => (entry.document === null ? [] : [parseJson<SceneGroup>(entry.document, "scene_groups.document")])),
      removedGroupIds: groups.filter((entry) => entry.document === null).map((entry) => entry.group_id as SceneGroupId),
      conflicts: conflicts
        .filter((entry) => entry.closed_revision === null)
        .map((entry) => parseJson<SceneConflict>(entry.document, "scene_conflicts.document")),
      closedConflictIds: conflicts.filter((entry) => entry.closed_revision !== null).map((entry) => entry.conflict_id as SceneConflictId),
      ...(row.last_layout_revision > after
        ? { lastLayout: row.last_layout === null ? null : parseJson<SceneLayout>(row.last_layout, "workspace_scenes.last_layout") }
        : {}),
    },
  };
}

/* ------------------------------------------------------------------ *
 * Writing a scene
 * ------------------------------------------------------------------ */

/** Write every row a run of edits touched, which is every one whose revision is past the one it started from. */
function saveState(db: Database, row: SceneRow, after: SceneState, at: Instant): void {
  const since = row.revision;
  if (after.revision === since) return;
  const putItem = db.prepare(
    `INSERT INTO scene_items (scene_id, item_id, document, revision, removed_revision) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(scene_id, item_id) DO UPDATE SET
       document = excluded.document, revision = excluded.revision, removed_revision = excluded.removed_revision`,
  );
  for (const item of after.items.values()) {
    if (item.revision > since) putItem.run(row.scene_id, item.itemId, toJson(item), item.revision, null);
  }
  for (const { item, revision } of after.removedItems.values()) {
    if (revision > since) putItem.run(row.scene_id, item.itemId, toJson(item), item.revision, revision);
  }

  const putGroup = db.prepare(
    `INSERT INTO scene_groups (scene_id, group_id, document, revision) VALUES (?, ?, ?, ?)
     ON CONFLICT(scene_id, group_id) DO UPDATE SET document = excluded.document, revision = excluded.revision`,
  );
  for (const group of after.groups.values()) {
    if (group.revision > since) putGroup.run(row.scene_id, group.groupId, toJson(group), group.revision);
  }
  for (const [groupId, revision] of after.removedGroups) {
    if (revision > since) putGroup.run(row.scene_id, groupId, null, revision);
  }

  const putConflict = db.prepare(
    `INSERT INTO scene_conflicts (scene_id, conflict_id, subject_id, field, document, revision, closed_revision)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(scene_id, conflict_id) DO UPDATE SET
       subject_id = excluded.subject_id, field = excluded.field, document = excluded.document, revision = excluded.revision, closed_revision = excluded.closed_revision`,
  );
  const saveConflict = (conflict: SceneConflict, closedRevision: number | null) =>
    putConflict.run(row.scene_id, conflict.conflictId, conflict.subject.id, conflict.field, toJson(conflict), conflict.revision, closedRevision);
  // The closed ones first: a new conflict may be about the same part as one that has just ended.
  for (const { conflict, revision } of after.closedConflicts.values()) {
    if (revision > since) saveConflict(conflict, revision);
  }
  for (const conflict of after.conflicts.values()) {
    if (conflict.revision > since) saveConflict(conflict, null);
  }

  db.prepare("UPDATE workspace_scenes SET revision = ?, last_layout = ?, last_layout_revision = ?, updated_at = ? WHERE scene_id = ?").run(
    after.revision,
    after.lastLayout === null ? null : toJson(after.lastLayout),
    after.lastLayoutRevision,
    at,
    row.scene_id,
  );
}

function loggedCommand(db: Database, sceneId: string, commandId: string): { payload_digest: string; outcome: string } | undefined {
  return oneRow(db, "SELECT payload_digest, outcome FROM scene_commands WHERE scene_id = ? AND command_id = ?", sceneId, commandId);
}

function logCommand(
  db: Database,
  entry: { sceneId: string; commandId: string; kind: string; clientId: string; digest: string; outcome: unknown; revision: number; at: Instant },
): void {
  db.prepare(
    `INSERT INTO scene_commands (scene_id, command_id, kind, client_id, payload_digest, outcome, revision, applied_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(entry.sceneId, entry.commandId, entry.kind, entry.clientId, entry.digest, toJson(entry.outcome), entry.revision, entry.at);
}

/**
 * Forget what is past the stated retention: the oldest commands, and the rows of whatever left the scene no later than
 * they did. What a person wrote on an item that is gone stays until the conflict holding it is settled.
 */
function pruneScene(db: Database, sceneId: string, at: Instant): void {
  const overflow = oneRow<{ sequence: number }>(
    db,
    "SELECT sequence FROM scene_commands WHERE scene_id = ? ORDER BY sequence DESC LIMIT 1 OFFSET ?",
    sceneId,
    WORKSPACE_LIMITS.retainedCommands,
  );
  const oldest = oneRow<{ applied_at: string }>(
    db,
    "SELECT applied_at FROM scene_commands WHERE scene_id = ? ORDER BY sequence LIMIT 1",
    sceneId,
  );
  const cutoff = new Date(Date.parse(at) - WORKSPACE_LIMITS.retainedDays * 86_400_000).toISOString();
  const aged =
    oldest === undefined || oldest.applied_at >= cutoff
      ? undefined
      : oneRow<{ sequence: number | null }>(
          db,
          "SELECT MAX(sequence) AS sequence FROM scene_commands WHERE scene_id = ? AND applied_at < ?",
          sceneId,
          cutoff,
        );
  const upTo = Math.max(overflow?.sequence ?? 0, aged?.sequence ?? 0);
  if (upTo === 0) return;
  db.prepare(
    `UPDATE workspace_scenes SET retained_from = MAX(retained_from,
       (SELECT COALESCE(MAX(revision), 0) FROM scene_commands WHERE scene_id = ? AND sequence <= ?)) WHERE scene_id = ?`,
  ).run(sceneId, upTo, sceneId);
  db.prepare("DELETE FROM scene_commands WHERE scene_id = ? AND sequence <= ?").run(sceneId, upTo);
  db.prepare("DELETE FROM scene_revisions WHERE scene_id = ? AND revision < (SELECT retained_from FROM workspace_scenes WHERE scene_id = ?)")
    .run(sceneId, sceneId);
  const past = "(SELECT retained_from FROM workspace_scenes WHERE scene_id = ?)";
  db.prepare(
    `DELETE FROM scene_items WHERE scene_id = ? AND removed_revision <= ${past}
       AND item_id NOT IN (SELECT subject_id FROM scene_conflicts WHERE scene_id = ? AND closed_revision IS NULL)`,
  ).run(sceneId, sceneId, sceneId);
  db.prepare(`DELETE FROM scene_groups WHERE scene_id = ? AND document IS NULL AND revision <= ${past}`).run(sceneId, sceneId);
  db.prepare(`DELETE FROM scene_conflicts WHERE scene_id = ? AND closed_revision <= ${past}`).run(sceneId, sceneId);
}

/** The scene, if this node may write it. A workspace is ordered by its home node alone, as a conversation is. */
function writableScene(db: Database, scope: SceneScope, nodeId: string): SceneRow | SceneRefusal {
  const row = sceneRow(db, scope);
  if (row === undefined) return { ok: false, code: "SCENE_UNKNOWN" };
  if (row.home_node_id !== nodeId) return { ok: false, code: "AUTHORITY_HELD_ELSEWHERE", homeNodeId: row.home_node_id };
  return row;
}

export interface SceneWrite extends SceneScope {
  /** This node. */
  nodeId: string;
  clientId: WorkspaceClientId;
  at: Instant;
}

/** Thrown inside the transaction, so nothing the request had already done stays. */
class DraftLetGo extends Error {}

/** Whether an edit that was waiting for a choice before these commands no longer is. */
function letsDraftGo(before: SceneState, after: SceneState): boolean {
  return [...before.conflicts.values()].some((conflict) => {
    const left = new Set((after.conflicts.get(conflict.conflictId)?.drafts ?? []).map((draft) => draft.commandId));
    return conflict.drafts.some((draft) => !left.has(draft.commandId));
  });
}

interface SceneCommandsInput extends SceneWrite {
  commands: readonly SceneCommand[];
  checkTarget?: SceneEditContext["checkTarget"];
  /**
   * Whoever sends these may not decide a conflict. An edit can end one without a choice being sent: it replaces its own
   * screen's draft, says what a draft says, or takes the item away. A request that would is refused whole.
   */
  keepDrafts?: boolean;
}

/** Apply commands in order. Each succeeds, is held or is refused alone; one seen before answers with its first outcome. */
export function applySceneCommands(
  db: Database,
  input: SceneCommandsInput,
): { ok: true; outcomes: SceneCommandOutcome[]; revision: number } | SceneRefusal | { ok: false; code: "DRAFT_WAITS" } {
  try {
    return applyCommands(db, input);
  } catch (cause) {
    if (cause instanceof DraftLetGo) return { ok: false, code: "DRAFT_WAITS" };
    throw cause;
  }
}

function applyCommands(
  db: Database,
  input: SceneCommandsInput,
): { ok: true; outcomes: SceneCommandOutcome[]; revision: number } | SceneRefusal {
  return transaction(db, () => {
    const row = writableScene(db, input, input.nodeId);
    if ("ok" in row) return row;
    const start = loadState(db, row, { itemIds: input.commands.flatMap(sceneCommandItemIds) });
    let state = start;
    let cursor = headCursor(db, row);
    const outcomes: SceneCommandOutcome[] = [];
    const ownRevisions = new Set<number>();
    for (const command of input.commands) {
      const { commandId, base, ...edit } = command;
      // Without its base: pages that share a queue may each send an edit as made on the scene they hold. It is one edit.
      const digest = payloadDigest(asJsonValue({ clientId: input.clientId, edit }));
      const logged = loggedCommand(db, row.scene_id, commandId);
      let outcome: SceneCommandOutcome;
      if (logged !== undefined && logged.payload_digest !== digest) {
        const message = "that command id was already used for something else";
        outcome = { commandId, status: "rejected", revision: state.revision, cursor, code: "IDEMPOTENCY_KEY_REUSED", message };
      } else if (logged !== undefined) {
        outcome = parseJson<SceneCommandOutcome>(logged.outcome, "scene_commands.outcome");
      } else {
        const before = state;
        const applied = applySceneCommand(state, command, {
          clientId: input.clientId,
          at: input.at,
          ownRevisions,
          base: heldRevision(db, row, base) ?? 0,
          ...(input.checkTarget === undefined ? {} : { checkTarget: input.checkTarget }),
        });
        state = applied.state;
        if (state !== before) {
          cursor = recordRevision(db, { sceneId: row.scene_id, before: cursor, revision: state.revision, commandId, digest, at: input.at });
        }
        outcome = { ...applied.outcome, cursor };
        logCommand(db, {
          sceneId: row.scene_id, commandId, kind: command.type, clientId: input.clientId, digest, outcome, revision: state.revision, at: input.at,
        });
      }
      const made = revisionMadeBy(outcome);
      if (made !== undefined) ownRevisions.add(made);
      outcomes.push(outcome);
    }
    if (input.keepDrafts === true && letsDraftGo(start, state)) throw new DraftLetGo();
    saveState(db, row, state, input.at);
    pruneScene(db, row.scene_id, input.at);
    return { ok: true, outcomes, revision: state.revision };
  });
}

/** Settle a conflict with a person's choice, once, as it was on the scene at `after`. */
export function resolveStoredSceneConflict(
  db: Database,
  input: SceneWrite & { conflictId: string; commandId: string; after: SceneCursor; expectedRevision: number; choice: SceneConflictChoice },
): { ok: true; resolvedRevision: number; resolvedCursor: SceneCursor } | SceneRefusal | { ok: false; code: SceneResolutionCode; message: string } {
  return transaction(db, () => {
    const row = writableScene(db, input, input.nodeId);
    if ("ok" in row) return row;
    const { conflictId, commandId, expectedRevision, choice, clientId, at } = input;
    const digest = payloadDigest(asJsonValue({ clientId, conflictId, commandId, expectedRevision, choice }));
    const logged = loggedCommand(db, row.scene_id, commandId);
    if (logged !== undefined) {
      if (logged.payload_digest !== digest) {
        return { ok: false, code: "IDEMPOTENCY_KEY_REUSED", message: "that command id was already used for something else" };
      }
      const made = parseJson<{ revision: number; cursor: SceneCursor }>(logged.outcome, "scene_commands.outcome");
      return { ok: true, resolvedRevision: made.revision, resolvedCursor: made.cursor };
    }
    const result = resolveSceneConflict(loadState(db, row, { conflictId }), { conflictId, expectedRevision, choice, commandId }, { clientId, at });
    if (!result.ok) return result;
    // The conflict's revision is the one they were shown only if it was reached the same way.
    if ((heldRevision(db, row, input.after) ?? -1) < expectedRevision) {
      return { ok: false, code: "CONFLICT_CHANGED", message: "the scene this conflict was shown on is not this one's past; look at it again" };
    }
    const { revision } = result.state;
    const cursor = recordRevision(db, { sceneId: row.scene_id, before: headCursor(db, row), revision, commandId, digest, at });
    saveState(db, row, result.state, at);
    logCommand(db, { sceneId: row.scene_id, commandId, kind: "conflict.resolve", clientId, digest, outcome: { revision, cursor }, revision, at });
    pruneScene(db, row.scene_id, at);
    return { ok: true, resolvedRevision: revision, resolvedCursor: cursor };
  });
}

/* ------------------------------------------------------------------ *
 * What one screen is looking at
 * ------------------------------------------------------------------ */

/** Where a screen was looking, without anything that has left the scene since. A screen not seen before starts afresh. */
export function readSceneView(
  db: Database,
  scope: SceneScope & { clientId: string },
): { view: SceneViewState; savedAt: Instant | null } | undefined {
  const scene = sceneRow(db, scope);
  if (scene === undefined) return undefined;
  const row = oneRow<{ document: string; updated_at: string }>(
    db,
    "SELECT document, updated_at FROM scene_view_states WHERE scene_id = ? AND client_id = ?",
    scope.sceneId,
    scope.clientId,
  );
  if (row === undefined) return { view: DEFAULT_SCENE_VIEW, savedAt: null };
  const view = parseJson<SceneViewState>(row.document, "scene_view_states.document");
  const items = new Set(
    allRows<{ item_id: string }>(db, "SELECT item_id FROM scene_items WHERE scene_id = ? AND removed_revision IS NULL", scope.sceneId)
      .map((entry) => entry.item_id),
  );
  const groups = new Set(
    allRows<{ group_id: string }>(db, "SELECT group_id FROM scene_groups WHERE scene_id = ? AND document IS NOT NULL", scope.sceneId)
      .map((entry) => entry.group_id),
  );
  return {
    view: {
      ...view,
      selection: view.selection.filter((itemId) => items.has(itemId)),
      focusItemId: view.focusItemId !== null && items.has(view.focusItemId) ? view.focusItemId : null,
      collapsedGroupIds: view.collapsedGroupIds.filter((groupId) => groups.has(groupId)),
    },
    savedAt: row.updated_at as Instant,
  };
}

/** Remember where a screen is looking. The last write wins, and no scene revision moves. `false`: no such scene. */
export function writeSceneView(db: Database, scope: SceneScope & { clientId: string; view: SceneViewState; at: Instant }): boolean {
  return transaction(db, () => {
    if (sceneRow(db, scope) === undefined) return false;
    db.prepare(
      `INSERT INTO scene_view_states (scene_id, client_id, document, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(scene_id, client_id) DO UPDATE SET document = excluded.document, updated_at = excluded.updated_at`,
    ).run(scope.sceneId, scope.clientId, toJson(scope.view), scope.at);
    db.prepare(
      `DELETE FROM scene_view_states WHERE scene_id = ? AND client_id NOT IN (
         SELECT client_id FROM scene_view_states WHERE scene_id = ? ORDER BY client_id = ? DESC, updated_at DESC LIMIT ?)`,
    ).run(scope.sceneId, scope.sceneId, scope.clientId, WORKSPACE_LIMITS.viewsPerScene);
    return true;
  });
}

/** One item of a scene this node is the home of, by its id alone: for work that names the item it was started from. */
export function storedSceneItem(db: Database, input: { homeNodeId: string; itemId: string }): { document: unknown; onScene: boolean } | undefined {
  const row = oneRow<{ document: string; removed_revision: number | null }>(
    db,
    `SELECT i.document, i.removed_revision FROM scene_items i
       JOIN workspace_scenes s ON s.scene_id = i.scene_id JOIN workspaces w ON w.workspace_id = s.workspace_id
      WHERE i.item_id = ? AND w.home_node_id = ? ORDER BY (i.removed_revision IS NULL) DESC, i.rowid DESC LIMIT 1`,
    input.itemId,
    input.homeNodeId,
  );
  return row === undefined ? undefined : { document: parseJson<unknown>(row.document, "scene_items.document"), onScene: row.removed_revision === null };
}
