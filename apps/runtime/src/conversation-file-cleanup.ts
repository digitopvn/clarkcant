import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { type Database, blobStillReferenced, deleteSessionTraces, inTransaction, sessionFilesOfDeletedConversations } from "@clarkcant/storage";
import { removeBlob, removeStagedBlob, stagingDir } from "./blobs.ts";
import { isWithinRoot } from "./path-roots.ts";
import { sessionsDirectory } from "./session-store.ts";

/** Durable post-commit cleanup. Failed unlinks stay queued for the next sweep or start. */
export function sweepConversationFileCleanup(deps: {db: Database; dataDir: string}): {pending: number} {
  if (inTransaction(deps.db)) throw new Error("file cleanup must wait for commit");
  const rows = deps.db.prepare("SELECT kind,path FROM conversation_file_cleanup").all() as {kind: "blob" | "staging"; path: string}[];
  for (const row of rows) {
    const shared = row.kind === "blob" && blobStillReferenced(deps.db, row.path);
    const path = row.kind === "blob" ? row.path : join(stagingDir(deps.dataDir), row.path);
    const removed = shared || !existsSync(path) || (row.kind === "blob"
      ? removeBlob({...deps, blobPath: row.path}) : removeStagedBlob({...deps, stagingRef: row.path}));
    if (removed) deps.db.prepare("DELETE FROM conversation_file_cleanup WHERE kind = ? AND path = ?").run(row.kind, row.path);
  }
  for (const file of sessionFilesOfDeletedConversations(deps.db)) {
    try {
      if (isWithinRoot(sessionsDirectory(deps.dataDir), file.path)) rmSync(file.path, {force: true});
      deleteSessionTraces(deps.db, file.sessionId);
    } catch { /* The row keeps its place in the queue. */ }
  }
  return {pending: sessionFilesOfDeletedConversations(deps.db).length + Number((deps.db.prepare("SELECT count(*) AS n FROM conversation_file_cleanup").get() as {n: number}).n)};
}
