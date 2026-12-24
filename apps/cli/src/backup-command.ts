import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  backUpDataFolder, checkDataFolderBackup, closeDataFolder, DataFolderError, findDataFolderBackup, listDataFolderBackups,
  restoreDataFolder,
} from "@clarkcant/storage";

import { backupTexts, type CommandLine } from "./backup-texts.ts";

/**
 * `clarkcant backup`: a copy of this node's data, whether it is sound, and putting it back.
 *
 * Like `instructions check` it talks to no node. Going back is for when the node cannot help: it is stopped, or it is a
 * version that cannot read the data it finds.
 */
export interface BackupCommandContext {
  /** The words after `backup`. */
  rest: readonly string[];
  dataDir: string;
  command: CommandLine;
  to: string | undefined;
  environment: Record<string, string | undefined>;
  now: () => string;
  print: (value: unknown, text: () => string) => void;
  warn: (text: string) => void;
  /** Raise the command's own kind of failure, which prints one line and exits 1. */
  refuse: (message: string) => never;
}

export function backupCommand({ rest, dataDir, command, to, environment, now, print, warn, refuse }: BackupCommandContext): number {
  const texts = backupTexts(environment);
  const [action = "create", named, extra] = rest;
  const wantsName = action === "check" || action === "restore";
  if (extra !== undefined || wantsName !== (named !== undefined) || (to !== undefined && action !== "create")) return refuse(texts.usage);
  try {
    switch (action) {
      case "create": {
        const backup = backUpDataFolder({ dataDir, into: to, now });
        print(backup, () => texts.made(backup, to === undefined, command));
        if (backup.unread.length > 0) warn(texts.unread(backup.unread));
        if (existsSync(".env")) warn(texts.setupKeys);
        return 0;
      }
      case "list": {
        const backups = listDataFolderBackups(dataDir);
        print({ backups }, () => texts.list(backups, command));
        return 0;
      }
      case "check": {
        const backup = checkDataFolderBackup(findDataFolderBackup(dataDir, named ?? ""));
        print(backup, () => texts.sound(backup));
        return 0;
      }
      case "restore": {
        const restored = restoreDataFolder({ backup: findDataFolderBackup(dataDir, named ?? ""), dataDir, now });
        print(restored, () => texts.restored(restored, command));
        return 0;
      }
      default:
        return refuse(texts.usage);
    }
  } catch (cause) {
    if (cause instanceof DataFolderError) return refuse(texts.problem(cause.problem, command));
    throw cause;
  }
}

/** `clarkcant status --private`: close the data folder to the computer's other accounts. The node may be running. */
export function keepPrivateCommand({ dataDir, command, environment, print, refuse }: BackupCommandContext): number {
  const texts = backupTexts(environment);
  const folder = resolve(dataDir);
  // A folder that is not a node's is somebody else's business, whoever may open it.
  if (!existsSync(join(folder, "identity.json"))) return refuse(texts.problem({ why: "no-data", dataDir: folder }, command));
  let outcome: ReturnType<typeof closeDataFolder>;
  try {
    outcome = closeDataFolder(folder);
  } catch (cause) {
    return refuse(texts.notClosed(folder, cause instanceof Error ? cause.message : String(cause)));
  }
  if (outcome === "not-here") return refuse(texts.closedElsewhere);
  if (outcome === "kept-open") return refuse(texts.keptOpen(folder));
  print({ dataDir: folder, private: true }, () => texts.closed(folder));
  return 0;
}
