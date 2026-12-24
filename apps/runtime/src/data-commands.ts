import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
