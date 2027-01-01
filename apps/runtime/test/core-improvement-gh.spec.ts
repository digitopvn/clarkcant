import { mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { ghCommand } from "../src/core-improvement-pull-request.ts";

describe("starting gh", () => {
  it("names the program and passes every argument as it is, without a shell", () => {
    const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "cc-gh-")));
    const title = "fix: a (weakness) & more";
    writeFileSync(join(folder, "gh.exe"), "", { mode: 0o755 });
    expect(ghCommand(["pr", "create", "--title", title], { Path: [folder, "relative"].join(delimiter) }, "win32"))
      .toEqual({ file: join(folder, "gh.exe"), args: ["pr", "create", "--title", title] });
    expect(ghCommand([], { PATH: "" }, "win32")).toBeUndefined();
    return removeTestDirectory(folder);
  });
});
