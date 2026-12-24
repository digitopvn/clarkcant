import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { DataFolderProblem } from "@clarkcant/storage";

/** What a person adds to one start so that an update goes on without a backup of the data. */
export const UPDATE_WITHOUT_BACKUP = "--update-without-backup";

const SOURCE = fileURLToPath(new URL("../../..", import.meta.url));

/**
 * What a person types to do something with this node's data while the node is stopped. It names the installation it belongs
 * to and the data folder, so it works from any folder.
 */
export function dataCommand(words: string, dataDir: string, inDocker = existsSync("/.dockerenv"), source = SOURCE): string {
  // The container's own data folder is the one the command takes by itself.
  if (inDocker) return `docker compose run --rm --entrypoint clarkcant clarkcant ${words}`;
  const quoted = (path: string): string => (/\s/.test(path) ? `"${path}"` : path);
  return `pnpm -C ${quoted(resolve(source))} clarkcant ${words} --data-dir ${quoted(resolve(dataDir))}`;
}

export function restoreCommand(name: string, dataDir: string, inDocker?: boolean, source?: string): string {
  return dataCommand(`backup restore ${name}`, dataDir, inDocker, source);
}

/**
 * How long a start that could not copy the data stays up before it ends. A container that restarts what ends would
 * otherwise copy everything again the moment the copy failed, for as long as it is left. Only the copy that failed after
 * its work is worth waiting over: the other reasons are found before any of it, and may pass by themselves. A container's
 * own process is the first one in it; a person at a terminal, or a script, is answered at once.
 */
export function pauseBeforeExit(problem: DataFolderProblem, pid = process.pid): number {
  return pid === 1 && problem.why === "cannot-copy" ? 15 * 60_000 : 0;
}
