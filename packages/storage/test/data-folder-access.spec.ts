import { chmodSync, mkdirSync, mkdtempSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { closeDataFolder, dataFolderIsOpenToOthers } from "../src/index.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

let home: string;
let data: string;

beforeEach(() => {
  // A place every account can reach, which the temporary folder of a macOS account is not.
  home = mkdtempSync(process.platform === "win32" ? join(tmpdir(), "clark-access-") : "/tmp/clark-access-");
  data = join(home, "data");
  mkdirSync(data);
  chmodSync(home, 0o755);
  chmodSync(data, 0o755);
});

afterEach(() => removeTestDirectory(home));

describe.skipIf(process.platform === "win32")("a data folder other accounts of the computer can go into", () => {
  it("is told apart from one that is closed, also when only the folder above it is", () => {
    expect(dataFolderIsOpenToOthers(data)).toBe(true);
    chmodSync(home, 0o750);
    expect(dataFolderIsOpenToOthers(data)).toBe(false);
    chmodSync(home, 0o755);
    chmodSync(data, 0o700);
    expect(dataFolderIsOpenToOthers(data)).toBe(false);
    expect(dataFolderIsOpenToOthers(join(home, "not there"))).toBe(false);
  });

  it("is found through a link to it", () => {
    symlinkSync(data, join(home, "link"));
    expect(dataFolderIsOpenToOthers(join(home, "link"))).toBe(true);
  });

  it("is closed to all but its owner when somebody asks for that", () => {
    expect(closeDataFolder(data)).toBe("closed");
    expect(statSync(data).mode & 0o777).toBe(0o700);
    expect(dataFolderIsOpenToOthers(data)).toBe(false);
  });
});

describe.runIf(process.platform === "win32")("a data folder on Windows", () => {
  it("is not judged by numbers that say nothing there", () => {
    expect(dataFolderIsOpenToOthers(data)).toBe(false);
    expect(closeDataFolder(data)).toBe("not-here");
  });
});
