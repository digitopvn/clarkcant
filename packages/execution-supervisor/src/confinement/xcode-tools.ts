import { execFile, execFileSync } from "node:child_process";
import { join } from "node:path";

import { realPath } from "./scope.ts";

/**
 * The record in which a Mac keeps where Apple's own `git`, `make` and compilers really are.
 *
 * `/usr/bin/git` is a stand-in that looks the program up each time and notes the answer in this file. A process that may
 * not see the file looks again on every call, which takes seconds. It may read it and not write it: what the file names
 * is run by the next command outside.
 */
let record: string | undefined | null;

export function xcodeToolRecords(platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== "darwin") return [];
  if (record === undefined) {
    record = null;
    try {
      // Fails where no developer tools are installed. Calling a stand-in there would open a dialog to install them.
      execFileSync("/usr/bin/xcode-select", ["-p"], { stdio: "ignore", timeout: 5_000 });
      const folder = realPath(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8", timeout: 5_000 }).trim());
      if (folder !== undefined) {
        record = join(folder, "xcrun_db");
        // Looked up once out here, so that the answer is there to read. Nothing waits for it and nothing depends on it.
        execFile("/usr/bin/git", ["--version"], { timeout: 60_000 }, () => undefined).unref();
      }
    } catch {
      // Without it these programs work as before, only slowly.
    }
  }
  return record === null ? [] : [record];
}
