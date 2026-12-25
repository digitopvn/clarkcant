import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  backUpDataFolder, backupsFolder, type DataFolderBackup, DataFolderError, finishInterruptedRestore, holdDataFolderStart, migrate, openDatabase, restoreDataFolder,
} from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

const SOURCE = pathToFileURL(join(import.meta.dirname, "..", "src", "data-folder-backup.ts")).href;
const NOW = "2026-12-24T15:00:00Z";

/** Kills its own process where a given rename would be, the way a power cut or a kill would. */
const CUT = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const real = fs.renameSync;
let seen = 0;
fs.renameSync = (...args) => {
  if ((seen += 1) === Number(process.env.CUT_AT)) process.kill(process.pid, "SIGKILL");
  return real(...args);
};
syncBuiltinESMExports();
`;

let dir: string;
let data: string;
let backup: DataFolderBackup;

const which = (folder: string): string => readFileSync(join(folder, "blobs", "which"), "utf8");
const whole = (folder: string): boolean => existsSync(join(folder, "node.sqlite")) && existsSync(join(folder, "identity.json"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clark-cut-"));
  data = join(dir, "data");
  afresh();
});

afterEach(async () => {
  await removeTestDirectory(dir);
});

/** Run one call of the module in a process that dies at its `cut`th rename. False once there is no such rename. */
function cutOff(call: string, cut: number): boolean {
  writeFileSync(join(dir, "cut.mjs"), CUT);
  writeFileSync(
    join(dir, "run.mjs"),
    `const { restoreDataFolder, finishInterruptedRestore } = await import(${JSON.stringify(SOURCE)});\n${call};\n`,
  );
  const ran = spawnSync(process.execPath, ["--import", pathToFileURL(join(dir, "cut.mjs")).href, join(dir, "run.mjs")], {
    env: { ...process.env, CUT_AT: String(cut) },
    encoding: "utf8",
  });
  if (ran.status === 0) return false;
  // Anything but the kill that was asked for is a failure of the code under test.
  expect(ran.stderr).not.toContain("Error");
  return true;
}

const restoring = (): string => `restoreDataFolder({ backup: ${JSON.stringify(backup.folder)}, dataDir: ${JSON.stringify(data)}, now: () => "${NOW}" })`;

/** A node with a backup, and work done since it was made. */
function afresh(): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(data, "blobs"), { recursive: true });
  const db = openDatabase({ path: join(data, "node.sqlite") });
  migrate(db);
  db.close();
  writeFileSync(join(data, "identity.json"), JSON.stringify({ nodeId: "node_a", label: "a" }));
  writeFileSync(join(data, "blobs", "which"), "in the backup");
  backup = backUpDataFolder({ dataDir: data, now: () => "2026-12-24T13:00:00Z" });
  writeFileSync(join(data, "blobs", "which"), "made after it");
}

describe("a restore that is cut off", () => {
  it("leaves the data as it was or is finished forwards, wherever it stops, and never leaves a folder that starts empty", () => {
    const ends = new Set<string>();
    let cuts = 0;
    for (let cut = 1; cut < 40; cut += 1) {
      afresh();
      if (!cutOff(restoring(), cut)) break;
      cuts += 1;
      const finished = finishInterruptedRestore(data);
      expect(whole(data)).toBe(true);
      if (finished === undefined) expect(which(data)).toBe("made after it");
      else {
        expect(finished.backup).toBe(backup.name);
        expect(which(data)).toBe("in the backup");
        expect(which(finished.before!)).toBe("made after it");
      }
      ends.add(finished === undefined ? "untouched" : "finished");
      expect(finishInterruptedRestore(data)).toBeUndefined();
    }
    expect(cuts).toBeGreaterThan(5);
    expect([...ends].sort()).toEqual(["finished", "untouched"]);
  }, 120_000);

  it("is still finished when finishing is cut off as well", () => {
    // The fifth rename is in the middle of moving the old data out.
    expect(cutOff(restoring(), 5)).toBe(true);
    for (let cut = 1; cutOff(`finishInterruptedRestore(${JSON.stringify(data)})`, cut); cut += 1) expect(cut).toBeLessThan(20);
    expect(whole(data)).toBe(true);
    expect(which(data)).toBe("in the backup");
  }, 120_000);

  it("is finished before another backup is put back, and no backup is made of the half of it", () => {
    expect(cutOff(restoring(), 5)).toBe(true);
    expect(() => backUpDataFolder({ dataDir: data, now: () => NOW })).toThrow(DataFolderError);
    const again = restoreDataFolder({ backup: backup.folder, dataDir: data, now: () => "2026-12-24T16:00:00Z" });
    expect(which(data)).toBe("in the backup");
    expect(which(again.before!)).toBe("in the backup");
    expect(readdirSync(backupsFolder(data)).filter((name) => name.startsWith("before-restore-"))).toHaveLength(2);
  });

  it("is not put back while a start holds the folder, and leaves the lock and the dependency locks where they are", () => {
    const release = holdDataFolderStart(data);
    const held = readdirSync(data).sort();
    expect(() => restoreDataFolder({ backup: backup.folder, dataDir: data, now: () => NOW })).toThrow(/in-use/u);
    expect(readdirSync(data).sort()).toEqual(held);
    release();
    mkdirSync(join(data, "locks"));
    writeFileSync(join(data, "locks", "a.json"), "{}");

    const restored = restoreDataFolder({ backup: backup.folder, dataDir: data, now: () => NOW });
    // Moved aside, a second start would make a new lock file and hold that one beside the first.
    expect(existsSync(join(data, "start.lock"))).toBe(true);
    // A copy made before they were copied does not have these, and the database it brings back refers to them.
    expect(existsSync(join(data, "locks", "a.json"))).toBe(true);
    expect(existsSync(join(restored.before!, "start.lock"))).toBe(false);
  });

  it("says why when it cannot be finished, and changes nothing", () => {
    expect(cutOff(restoring(), 5)).toBe(true);
    for (const name of readdirSync(backupsFolder(data))) if (name.startsWith("restoring-")) rmSync(join(backupsFolder(data), name), { recursive: true });
    const held = readdirSync(data).sort();
    expect(() => finishInterruptedRestore(data)).toThrow(/restore-unfinished/u);
    expect(readdirSync(data).sort()).toEqual(held);
  });

  it("leaves alone one that another container may still be running, whose process numbers say nothing here", () => {
    expect(cutOff(restoring(), 5)).toBe(true);
    const path = join(data, "restore-not-finished.json");
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), host: "another-container", pid: process.pid }));
    expect(() => finishInterruptedRestore(data)).toThrow(/"busy":true/u);
    const old = new Date(Date.now() - 120_000);
    utimesSync(path, old, old);
    expect(finishInterruptedRestore(data)?.backup).toBe(backup.name);
    expect(which(data)).toBe("in the backup");
  }, 60_000);

  it("can be got out of by putting a backup back when what it was putting together is gone", () => {
    expect(cutOff(restoring(), 5)).toBe(true);
    for (const name of readdirSync(backupsFolder(data))) if (name.startsWith("restoring-")) rmSync(join(backupsFolder(data), name), { recursive: true });
    restoreDataFolder({ backup: backup.folder, dataDir: data, now: () => "2026-12-24T16:00:00Z" });
    expect(whole(data)).toBe(true);
    expect(which(data)).toBe("in the backup");
    expect(finishInterruptedRestore(data)).toBeUndefined();
  }, 60_000);
});
