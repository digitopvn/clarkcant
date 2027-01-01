/**
 * Where a Pi Durable run's files are, for a host that has to look at or remove them without loading the backend.
 * Plain files only: nothing here imports the Pi SDK, so it works with the pilot off.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

/** The directory name of one run. */
export const durableRunName = (runId: string): string => createHash("sha256").update(runId).digest("hex");

/** The instructions a run was admitted with, which it keeps for as long as it lasts. */
export function admittedDurableInstructions(directory: string, runId: string): string | undefined {
  const file = join(directory, durableRunName(runId), "owner.json");
  if (!existsSync(file)) return undefined;
  return (JSON.parse(readFileSync(file, "utf8")) as { instructions?: string }).instructions;
}

/**
 * Remove every run's directory that is not one of `runIds`: the request, transcript and answer of work the host no
 * longer has. Only directories named like a run are touched. One that cannot be removed now (a file still open) is
 * left for the next call. Answers how many went.
 */
export function removeDurableRunsExcept(directory: string, runIds: Iterable<string>): number {
  if (!existsSync(directory)) return 0;
  const kept = new Set([...runIds].map(durableRunName));
  let removed = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f]{64}$/.test(entry.name) || kept.has(entry.name)) continue;
    try {
      rmSync(join(directory, entry.name), { recursive: true, force: true });
      removed += 1;
    } catch {
      // Tried again by the next sweep.
    }
  }
  return removed;
}
