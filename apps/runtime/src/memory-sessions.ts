import { rmSync } from "node:fs";
import { basename, join } from "node:path";

import {
  type Database, type GivenNote,
  deleteSessionTraces, getSessionFile, holdsOutdatedMemory, pruneMemoryGiven, recordMemoryGiven, sessionsWithOutdatedMemory,
} from "@clarkcant/storage";

import { isWithinRoot } from "./path-roots.ts";
import { sessionsDirectory } from "./session-store.ts";

export type { GivenNote };

/**
 * Keeping a removed note out of what the model still holds.
 *
 * A model session keeps everything it was ever given, in memory while it runs and in its file afterwards. So the node
 * notes which notes each session was given. When the owner removes one, or its words change by their hand, the sessions
 * that hold it end: an idle one at once, a running one as soon as its reply is done. Its file goes with it, and the
 * conversation goes on in a fresh session told what the conversation holds, as after a change of model. A session that
 * never held the note is left alone.
 *
 * Which sessions have to go is in the database and written with the removal itself, so a node that stops in between
 * finishes at its next start.
 */
export interface MemorySessions {
  /** These notes are about to be sent to this session. */
  given(sessionId: string, notes: readonly GivenNote[]): void;
  /** Whether this session holds a note that was removed or reworded since. */
  outdated(sessionId: string): boolean;
  /** This session is over, whatever ended it: nothing writes to its file any more. */
  ended(sessionId: string): void;
  /** Notes were removed or reworded: end what holds them, as far as nothing is running on it. */
  refresh(): void;
  /** Who runs the sessions. It lets go of every idle one that is outdated, and says `ended` for each. */
  runsOn(dropIdle: () => void): void;
}

export function createMemorySessions(deps: { db: Database; dataDir: string }): MemorySessions {
  const { db } = deps;
  /** Sessions of this process that were given notes and have not ended, so their file may still be written to. */
  const live = new Set<string>();
  let dropIdle: () => void = () => undefined;

  const clear = (): void => {
    for (const sessionId of sessionsWithOutdatedMemory(db)) {
      if (live.has(sessionId)) continue;
      try {
        const file = getSessionFile(db, sessionId);
        const folder = sessionsDirectory(deps.dataDir);
        // The path is as it was when the session began. A node moved, or restored into another folder, has the file in its own.
        if (file !== undefined) rmSync(isWithinRoot(folder, file.path) ? file.path : join(folder, basename(file.path)), { force: true });
        deleteSessionTraces(db, sessionId);
      } catch (cause) {
        // It stays marked, and is tried again after the next removal and at the next start.
        const code = (cause as { code?: string } | null)?.code ?? "failed";
        process.stderr.write(`memory: the file of a model session that held a removed note is still there (${code})\n`);
      }
    }
  };

  // Nothing runs yet, so what is marked was left by a node that stopped before it was done.
  clear();
  pruneMemoryGiven(db);

  return {
    given(sessionId, notes) {
      if (notes.length === 0) return;
      live.add(sessionId);
      recordMemoryGiven(db, sessionId, notes);
    },
    outdated: (sessionId) => holdsOutdatedMemory(db, sessionId),
    ended(sessionId) {
      if (live.delete(sessionId)) clear();
    },
    refresh() {
      dropIdle();
      clear();
    },
    runsOn(drop) {
      dropIdle = drop;
    },
  };
}
