import type { TaskServiceDeps } from "@clarkcant/core";
import { allRows, appendEvent, parseJson, type Database } from "@clarkcant/storage";

/**
 * What one screenshot took, as the named times and costs an evidence record holds (`timings`, `costs`).
 *
 * A picture is measured where it is taken and looked up by its digest when a README takes it, so a later answer never
 * has to guess. Taking one calls no model and no paid service, so its cost is worked out as nothing and says that it is
 * an estimate. A picture this node did not take has no time and no cost here, and none is made up for it.
 */
export interface ShotMeasurement {
  about: string;
  timings: { name: string; ms: number }[];
  costs: { name: string; usd: number; estimated: boolean }[];
}

const TAKEN = "screenshot.taken";
const ACCEPTED = "screenshot.accepted";
type Deps = Pick<TaskServiceDeps, "db" | "nodeId" | "newId" | "now">;
type Where = { conversationId: string; taskId: string; runId?: string };

/** Missing accounting leaves the time unknown. It cannot change how a capture or a draft ends. */
function note(deps: Deps, kind: string, where: Where, document: unknown): void {
  try {
    appendEvent(deps.db, { eventId: deps.newId("evt"), stream: "task", kind, nodeId: deps.nodeId, ...where, occurredAt: deps.now(), document });
  } catch {
    // Said by the reader: this picture was not measured.
  }
}

/** `ms` is left out for a picture taken by the person's desktop: two clocks say nothing about how long that took. */
export function recordShotTaken(deps: Deps, where: Where, shot: { digest: string; ms?: number }): void {
  if (shot.ms === undefined) note(deps, TAKEN, where, { version: 1, digest: shot.digest });
  else if (Number.isFinite(shot.ms) && shot.ms >= 0) note(deps, TAKEN, where, { version: 1, digest: shot.digest, ms: Math.round(shot.ms) });
}

/** The first time this conversation got exactly these pixels. Taking the same page again does not change what it cost. */
function takenIn(db: Database, conversationId: string, digest: string): { ms?: number } | undefined {
  for (const row of allRows<{ document: string }>(db,
    "SELECT document FROM events WHERE stream = 'task' AND kind = ? AND conversation_id = ? ORDER BY source_sequence", TAKEN, conversationId)) {
    const shot = parseJson<{ digest?: unknown; ms?: unknown }>(row.document, "events.document");
    if (shot.digest === digest) return typeof shot.ms === "number" ? { ms: shot.ms } : {};
  }
  return undefined;
}

/** One record for each picture a README draft took in. */
export function recordShotsAccepted(deps: Deps, where: Where, digests: readonly string[]): void {
  for (const digest of digests) {
    let taken: ReturnType<typeof takenIn>;
    try {
      taken = takenIn(deps.db, where.conversationId, digest);
    } catch {
      // An unreadable event leaves this picture unmeasured.
    }
    note(deps, ACCEPTED, where, {
      about: `README screenshot ${digest}`,
      timings: taken?.ms === undefined ? [] : [{ name: "capture", ms: taken.ms }],
      costs: taken === undefined ? [] : [{ name: "capture", usd: 0, estimated: true }],
    } satisfies ShotMeasurement);
  }
}

/** What each picture a draft took in had taken, in the order they stand in the README. */
export function acceptedShots(db: Database, taskId: string): ShotMeasurement[] {
  return allRows<{ document: string }>(db,
    "SELECT document FROM events WHERE stream = 'task' AND kind = ? AND task_id = ? ORDER BY source_sequence", ACCEPTED, taskId)
    .map((row) => parseJson<ShotMeasurement>(row.document, "events.document"));
}
