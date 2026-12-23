import type { Instant, SceneSnapshot } from "@clarkcant/contracts";

import { oneRow, type Database } from "../db.ts";
import { readSceneSnapshot } from "./workspace.ts";

/** The person's default scene as it is now. `undefined` when nothing has asked for a workspace yet: reading makes none. */
export function readDefaultScene(db: Database, owner: { homeNodeId: string; ownerPrincipalId: string }): SceneSnapshot | undefined {
  const row = oneRow<{ default_scene_id: string }>(
    db,
    "SELECT default_scene_id FROM workspaces WHERE home_node_id = ? AND owner_principal_id = ? AND is_default = 1",
    owner.homeNodeId,
    owner.ownerPrincipalId,
  );
  return row === undefined ? undefined : readSceneSnapshot(db, { sceneId: row.default_scene_id, ownerPrincipalId: owner.ownerPrincipalId });
}

/** When a widget last changed, and what the newest record of it in a conversation says for someone who cannot see it. */
export function readWidgetGist(db: Database, instanceId: string): { changedAt: Instant; text: string | undefined } | undefined {
  const row = oneRow<{ updated_at: string }>(db, "SELECT updated_at FROM widget_instances WHERE instance_id = ?", instanceId);
  if (row === undefined) return undefined;
  const said = oneRow<{ text: string | null }>(
    db,
    // The one field, not the whole document: a row an older version wrote may not parse as today's snapshot.
    `SELECT json_extract(document, '$.textAlternative') AS text FROM widget_snapshots
      WHERE instance_id = ? AND json_valid(document) ORDER BY captured_at DESC LIMIT 1`,
    instanceId,
  );
  // SAFETY: the column is only ever written from an `Instant`.
  return { changedAt: row.updated_at as Instant, text: typeof said?.text === "string" && said.text !== "" ? said.text : undefined };
}
