import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  backUpDataFolder, checkDataFolderBackup, closeDataFolder, DataFolderError, findDataFolderBackup, holdsNodeData, listDataFolderBackups,
  restoreDataFolder,
} from "@clarkcant/storage";

import { backupTexts, type BackupTexts, type CommandLine } from "./backup-texts.ts";

/**
 * `clarkcant backup`: a copy of this node's data, whether it is sound, and putting it back.
 *
 * Like `instructions check` it talks to no node. Going back is for when the node cannot help: it is stopped, or it is a
 * version that cannot read the data it finds.
 */
export interface BackupCommandContext {
  /** The words after `backup`. */
  rest: readonly string[];
  /** The data folder that was named, if any. */
  dataDir: string | undefined;
  /** Where a node keeps its data when none is named, the most usual place first. */
  places: readonly [string, ...string[]];
  /** The whole command to type, as this person runs it: with `pnpm` from a checkout, and for a data folder when one is given. */
  command: (words: string, dataDir?: string) => string;
  /** The folder of the checkout this command runs from, whose `.env` holds what was typed during setup. */
  checkout: string | undefined;
  /** Whether the person names the folder in the command itself, so that what it answers has to name it too. */
  nameDataDir: boolean;
  to: string | undefined;
  environment: Record<string, string | undefined>;
  now: () => string;
  print: (value: unknown, text: () => string) => void;
  warn: (text: string) => void;
  /** Raise the command's own kind of failure, which prints one line and exits 1. */
  refuse: (message: string) => never;
}

/**
 * The data folder nobody named. Taking the wrong one would copy, or replace, the data of another node, so it is the one
 * folder there is, in whatever state it is: a damaged identity file is a reason to put a copy back, not to look elsewhere.
 */
function findDataDir({ places, refuse }: BackupCommandContext, texts: BackupTexts, restoring: boolean): string {
  const [first, ...others] = places.filter(holdsNodeData);
  if (others.length > 0 && first !== undefined) return refuse(texts.whichFolder([first, ...others]));
  if (first === undefined && restoring) return refuse(texts.noFolder(places));
  return first ?? places[0];
}

export function backupCommand(context: BackupCommandContext): number {
  const { rest, to, environment, now, print, warn, refuse } = context;
  const texts = backupTexts(environment);
  const [action = "create", named, extra] = rest;
  const wantsName = action === "check" || action === "restore";
  if (extra !== undefined || wantsName !== (named !== undefined) || (to !== undefined && action !== "create")) return refuse(texts.usage);
  const dataDir = context.dataDir ?? findDataDir(context, texts, action === "restore");
  const nameIt = context.nameDataDir || (context.dataDir === undefined && dataDir !== context.places[0]);
  const command: CommandLine = (words) => context.command(words, nameIt ? dataDir : undefined);
  const warnUnread = ({ unread }: { unread: readonly string[] }): void => {
    if (unread.length > 0) warn(texts.unread(unread));
  };
  try {
    switch (action) {
      case "create": {
        const backup = backUpDataFolder({ dataDir, into: to, now });
        print(backup, () => texts.made(backup, to === undefined, command));
        warnUnread(backup);
        const keys = context.checkout === undefined ? undefined : join(context.checkout, ".env");
        if (keys !== undefined && existsSync(keys)) warn(texts.setupKeys(keys));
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
        warnUnread(backup);
        return 0;
      }
      case "restore": {
        const restored = restoreDataFolder({ backup: findDataFolderBackup(dataDir, named ?? ""), dataDir, now });
        print(restored, () => texts.restored(restored, command));
        warnUnread(restored.backup);
        if (restored.notLinked.length > 0) warn(texts.notLinked(restored.notLinked));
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
export function keepPrivateCommand(context: BackupCommandContext): number {
  const { environment, print, refuse } = context;
  const texts = backupTexts(environment);
  const dataDir = context.dataDir ?? findDataDir(context, texts, false);
  const command: CommandLine = (words) => context.command(words, context.nameDataDir ? dataDir : undefined);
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
