import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { dropOldExecuteBit } from "../setup.mjs";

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
  const commands = tracked("*package.json").flatMap(({ path }) => {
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

describe("a checkout that an older version set up", () => {
  function withCommandFile(mode: number | undefined, look: (file: string, root: string) => void): void {
    const root = mkdtempSync(join(tmpdir(), "clark-old-setup-"));
    const file = join(root, "packages", "widget-cli", "src", "cli.ts");
    try {
      mkdirSync(dirname(file), { recursive: true });
      if (mode !== undefined) {
        writeFileSync(file, "edited by the owner");
        chmodSync(file, mode);
      }
      look(file, root);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("gets its command file back as git keeps it, content untouched", () => {
    withCommandFile(0o755, (file, root) => {
      dropOldExecuteBit(root);
      expect(statSync(file).mode & 0o111).toBe(0);
      expect(readFileSync(file, "utf8")).toBe("edited by the owner");
    });
  });

  it("keeps a mode that git does not count as a change", () => {
    withCommandFile(0o600, (file, root) => {
      const before = statSync(file).mode;
      dropOldExecuteBit(root);
      expect(statSync(file).mode).toBe(before);
    });
  });

  it("does not stop the setup when the file is not there", () => {
    withCommandFile(undefined, (_file, root) => expect(() => dropOldExecuteBit(root)).not.toThrow());
  });
});
