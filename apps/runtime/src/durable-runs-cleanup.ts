import { join } from "node:path";

import { removeDurableRunsExcept } from "@clarkcant/pi-adapter/durable-files";
import { type Database, listWorkRunIdsOfBackend } from "@clarkcant/storage";

/**
 * Remove the Durable pilot's files for work this node no longer has: its conversation was deleted, or its record aged
 * out. Runs whether or not the pilot is on, so files left from when it was do not stay.
 */
export function sweepDurableRuns(deps: { db: Database; nodeId: string; dataDir: string }): number {
  return removeDurableRunsExcept(join(deps.dataDir, "durable-runs"), listWorkRunIdsOfBackend(deps.db, deps.nodeId, "pi-durable"));
}
