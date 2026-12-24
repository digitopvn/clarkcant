import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));

/** Tracked files that match, with the mode git keeps for each. */
function tracked(...paths: string[]): { path: string; mode: string }[] {
  const { stdout, status } = spawnSync("git", ["ls-files", "-s", "-z", "--", ...paths], { cwd: ROOT, encoding: "utf8" });
  expect(status).toBe(0);
  return stdout.split("\0").flatMap((line) => {
    const found = /^(\d+) \S+ \d+\t(.+)$/u.exec(line);
    return found?.[1] === undefined || found[2] === undefined ? [] : [{ mode: found[1], path: found[2] }];
  });
}

/**
 * `pnpm install` marks every file a workspace package names as its command executable. Where git does not keep it that
 * way, installing leaves a changed file behind, and `git pull` stops at the next update that touches it.
 */
describe("the commands of the workspace packages", () => {
  const commands = tracked("apps/*/package.json", "packages/*/package.json", "packs/*/package.json").flatMap(({ path }) => {
    const { bin } = JSON.parse(readFileSync(join(ROOT, path), "utf8")) as { bin?: string | Record<string, string> };
    const files = typeof bin === "string" ? [bin] : Object.values(bin ?? {});
    return files.map((file) => join(path, "..", file).replaceAll("\\", "/"));
  });

  it("are found", () => {
    expect(commands).toEqual(expect.arrayContaining(["apps/cli/src/main.ts", "packages/widget-cli/src/main.ts"]));
  });

  it.each(commands)("%s is committed as an executable file", (command) => {
    expect(tracked(command)).toEqual([{ path: command, mode: "100755" }]);
  });
});
