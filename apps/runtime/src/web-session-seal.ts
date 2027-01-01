import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Tells this node's data from a copy of it.
 *
 * A backup holds the browsers that were signed in when it was made, so putting it back would let in every browser
 * signed out since. A small file beside the database is written anew whenever a browser is signed out, and the database
 * remembers what was written and when the file last changed. A database put back by itself remembers an older file; a
 * whole directory put back holds a file that changed when it was unpacked, which is a time no archive can set. A
 * snapshot of the whole disk keeps both and cannot be told apart.
 */
const SEAL_FILE = "web-sessions.seal";

export function readWebSessionSeal(dataDir: string): string | undefined {
  try {
    const path = join(dataDir, SEAL_FILE);
    return `${readFileSync(path, "utf8").trim()}:${String(statSync(path, { bigint: true }).ctimeNs)}`;
  } catch {
    return undefined;
  }
}

/** Write a new one. A file that cannot be written gives a seal nothing matches, so the next start signs everyone out. */
export function renewWebSessionSeal(dataDir: string): string {
  try {
    const path = join(dataDir, SEAL_FILE);
    // Made new each time: writing into what is there would follow a link somebody put under this name.
    rmSync(path, { force: true });
    writeFileSync(path, `${randomBytes(16).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
    return readWebSessionSeal(dataDir) ?? "unwritten";
  } catch {
    return "unwritten";
  }
}
