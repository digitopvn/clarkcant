import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statfsSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  allRows, backUpBeforeUpdate, backUpDataFolder, backupsFolder, checkDataFolderBackup, currentSchemaVersion, DataFolderError, forgetUnfinishedUpdate, holdDataFolderStart, listDataFolderBackups,
  migrate, type Migration, openDatabase, restoreDataFolder, settleUpdateBackup, untoldUpdateBackup, type DataFolderProblem,
} from "../src/index.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

const step = (version: number, reversible: boolean, up: Migration["up"] = (db) => db.exec(`CREATE TABLE step_${String(version)} (id TEXT)`)): Migration =>
  ({ version, name: `step-${String(version)}`, reversible, up });

/** The version of Clark that is installed, and three that could come after it. */
const NOW = [step(1, true, (db) => db.exec("CREATE TABLE said (words TEXT)")), step(2, false)];
const ADDS = [...NOW, step(3, true)];
const CHANGES = [...ADDS, step(4, false)];
const breaksAt = (version: number, steps = [...CHANGES, step(5, false)]): Migration[] =>
  steps.map((one) => (one.version === version ? step(version, one.reversible, () => { throw new Error("this step does not work here"); }) : one));

let dir: string;
let data: string;
let clock: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clark-update-"));
  data = join(dir, "data");
  clock = Date.parse("2026-12-24T10:00:00.000Z");
  mkdirSync(join(data, "blobs"), { recursive: true });
  writeFileSync(join(data, "identity.json"), JSON.stringify({ nodeId: "node_1", label: "my clark" }));
  writeFileSync(join(data, "blobs", "a.png"), "picture");
  start(NOW);
  say("before");
});

afterEach(() => removeTestDirectory(dir));

const now = (): string => new Date((clock += 60_000)).toISOString();

/** What a start does with the data: the copy when one is due, then every step. */
function start(steps: readonly Migration[], options: { without?: boolean } = {}): { copy: string | undefined; copied: boolean } {
  let copied = false;
  const copy = backUpBeforeUpdate({ dataDir: data, now, migrations: steps, ...options, copying: () => { copied = true; } });
  const db = openDatabase({ path: join(data, "node.sqlite") });
  try {
    migrate(db, steps);
  } finally {
    db.close();
  }
  return { copy: copy?.name, copied };
}

function say(words: string): void {
  const db = openDatabase({ path: join(data, "node.sqlite") });
  db.prepare("INSERT INTO said VALUES (?)").run(words);
  db.close();
}

function look(folder = data, file = "node.sqlite"): { version: number; said: string[] } {
  const db = openDatabase({ path: join(folder, file), enableWal: false });
  try {
    return { version: currentSchemaVersion(db), said: allRows<{ words: string }>(db, "SELECT words FROM said ORDER BY rowid").map((row) => row.words) };
  } finally {
    db.close();
  }
}

const names = (): string[] => (existsSync(backupsFolder(data)) ? readdirSync(backupsFolder(data)).sort() : []);

function problemOf(run: () => unknown): DataFolderProblem | undefined {
  try {
    run();
  } catch (cause) {
    if (cause instanceof DataFolderError) return cause.problem;
    throw cause;
  }
  return undefined;
}

describe("an update the version before cannot follow", () => {
  it("copies the data first, whole and as it was, and the copy leads back", () => {
    const { copy } = start(CHANGES);
    expect(copy).toBe("before-update-2026-12-24T10-01-00Z");
    expect(look()).toEqual({ version: 4, said: ["before"] });
    const folder = join(backupsFolder(data), copy!);
    expect(checkDataFolderBackup(folder)).toMatchObject({ schemaVersion: 2 });

    say("after");
    restoreDataFolder({ backup: folder, dataDir: data, now });
    expect(look()).toEqual({ version: 2, said: ["before"] });
    expect(readFileSync(join(data, "blobs", "a.png"), "utf8")).toBe("picture");
  });

  it("makes no copy for steps that only add something, for a new data folder, or when there is nothing to do", () => {
    expect(start(ADDS)).toEqual({ copy: undefined, copied: false });
    rmSync(data, { recursive: true });
    mkdirSync(data);
    expect(start(CHANGES)).toEqual({ copy: undefined, copied: false });
    expect(start(CHANGES)).toEqual({ copy: undefined, copied: false });
    expect(names()).toEqual([]);
  });

  it("keeps the newest copy an update made, and every one a person made", () => {
    const own = backUpDataFolder({ dataDir: data, now }).name;
    const first = start(CHANGES).copy!;
    settleUpdateBackup(untoldUpdateBackup(data, 4)!);
    expect(names()).toEqual([own, first]);
    say("later");
    const second = start([...CHANGES, step(5, false)]).copy!;
    expect(names()).toEqual([own, second]);
    expect(look(join(backupsFolder(data), second), "backup.sqlite")).toEqual({ version: 4, said: ["before", "later"] });
  });

  it("is told of once, after it is through", () => {
    expect(untoldUpdateBackup(data, 2)).toBeUndefined();
    const copy = start(CHANGES).copy!;
    // The version from before, opening data the update never got to, has nothing to tell.
    expect(untoldUpdateBackup(data, 2)).toBeUndefined();
    const untold = untoldUpdateBackup(data, 4)!;
    expect(untold.name).toBe(copy);
    settleUpdateBackup(untold);
    expect(untoldUpdateBackup(data, 4)).toBeUndefined();
    expect(checkDataFolderBackup(untold.folder).name).toBe(copy);
  });
});

describe("an update that cannot have a copy", () => {
  // A file with no content of its own takes no room here; Windows sets the room aside at once.
  it.skipIf(process.platform === "win32")("stops before the copy when there is not enough room, and changes nothing", () => {
    const before = readFileSync(join(data, "node.sqlite"));
    const { bavail, bsize } = statfsSync(data);
    const huge = join(data, "blobs", "huge");
    writeFileSync(huge, "");
    truncateSync(huge, bavail * bsize * 2);

    const problem = problemOf(() => start(CHANGES));
    expect(problem).toMatchObject({ why: "no-space", folder: backupsFolder(data) });
    const { needs, free } = problem as Extract<DataFolderProblem, { why: "no-space" }>;
    expect(needs).toBeGreaterThan(free);
    expect(names()).toEqual([]);
    expect(readFileSync(join(data, "node.sqlite")).equals(before)).toBe(true);

    // On purpose, without one.
    expect(start(CHANGES, { without: true })).toEqual({ copy: undefined, copied: false });
    expect(look()).toEqual({ version: 4, said: ["before"] });
    expect(untoldUpdateBackup(data, 4)).toBeUndefined();
  });

  it("stops when the copy cannot be made", () => {
    writeFileSync(backupsFolder(data), "a file where the folder should be");
    expect(problemOf(() => start(CHANGES))).toMatchObject({ why: "cannot-copy" });
    expect(look()).toEqual({ version: 2, said: ["before"] });
  });

  it("stops while another Clark has the data open, whose later words would be in no copy", () => {
    const running = openDatabase({ path: join(data, "node.sqlite") });
    try {
      expect(problemOf(() => start(CHANGES))).toEqual({ why: "in-use", dataDir: data });
      expect(names()).toEqual([]);
      // One that only adds something is as it was: it needs no copy.
      expect(start(ADDS)).toEqual({ copy: undefined, copied: false });
    } finally {
      running.close();
    }
  });
});

describe("an update that is cut off", () => {
  it.skipIf(process.platform === "win32")("starts the copy again when it was cut off while copying, and leaves no half of one", async () => {
    // Large enough that the copy is still being written when the process is killed. It has no content, so it takes no room here.
    const large = join(data, "blobs", "large");
    writeFileSync(large, "");
    truncateSync(large, 2 ** 30);
    const storage = pathToFileURL(join(import.meta.dirname, "..", "src", "index.ts")).href;
    const copier = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", `
      import { backUpBeforeUpdate } from ${JSON.stringify(storage)};
      const migrations = [1, 2, 3].map((version) => ({ version, name: "step", reversible: false, up() {} }));
      backUpBeforeUpdate({ dataDir: ${JSON.stringify(data)}, migrations, now: () => "2026-12-24T10:00:00.000Z" });`], { stdio: "ignore" });
    const gone = once(copier, "exit");
    const half = join(backupsFolder(data), "before-update-2026-12-24T10-00-00Z.partial");
    await vi.waitUntil(() => existsSync(join(half, "files", "blobs", "large")), { timeout: 20_000, interval: 2 });
    copier.kill("SIGKILL");
    await gone;
    expect(names()).toEqual([basename(half)]);
    expect(listDataFolderBackups(data)).toEqual([]);
    expect(look()).toEqual({ version: 2, said: ["before"] });

    rmSync(large);
    const { copy } = start(CHANGES);
    expect(names()).toEqual([copy]);
  }, 40_000);

  it("lets one start at a time through, so a second cannot clear away the first one's unfinished copy", async () => {
    const release = holdDataFolderStart(data);
    mkdirSync(join(backupsFolder(data), "before-update-2026-12-24T11-00-00Z.partial"), { recursive: true });
    // Another process, as a second start is.
    const module = pathToFileURL(join(import.meta.dirname, "../src/index.ts")).href;
    const second = spawn(process.execPath, ["--input-type=module", "-e", `
      import { holdDataFolderStart } from ${JSON.stringify(module)};
      try { holdDataFolderStart(${JSON.stringify(data)}); console.log("through"); } catch (cause) { console.log(cause.problem.why); }
    `], { stdio: ["ignore", "pipe", "inherit"] });
    let said = "";
    second.stdout.on("data", (chunk: Buffer) => { said += chunk.toString(); });
    await once(second, "close");
    expect(said.trim()).toBe("in-use");
    expect(existsSync(join(backupsFolder(data), "before-update-2026-12-24T11-00-00Z.partial"))).toBe(true);

    release();
    holdDataFolderStart(data)();
  });

  it("copies once, however often a start fails at the first step", () => {
    expect(() => start(breaksAt(3))).toThrow("does not work here");
    const [copy] = names();
    expect(() => start(breaksAt(3))).toThrow("does not work here");
    expect(names()).toEqual([copy]);
    expect(start(CHANGES)).toEqual({ copy, copied: false });
  });

  it("replaces a damaged interrupted copy while the original data is still available", () => {
    expect(() => start(breaksAt(3))).toThrow("does not work here");
    const [old] = names();
    writeFileSync(join(backupsFolder(data), old!, "files", "blobs", "a.png"), "changed");
    const { copy, copied } = start(CHANGES);
    expect(copied).toBe(true);
    expect(copy).not.toBe(old);
    const folder = join(backupsFolder(data), copy!);
    expect(checkDataFolderBackup(folder).schemaVersion).toBe(2);
    restoreDataFolder({ backup: folder, dataDir: data, now });
    expect(look()).toEqual({ version: 2, said: ["before"] });
    expect(readFileSync(join(data, "blobs", "a.png"), "utf8")).toBe("picture");
  });

  it.each(["backup.sqlite", "manifest.json", "files/blobs/a.png", "update-not-finished.json"])("preserves the only way back after an irreversible step when %s is damaged", (file) => {
    expect(() => start(breaksAt(5))).toThrow("does not work here");
    const [copy] = names();
    const folder = join(backupsFolder(data), copy!);
    writeFileSync(join(folder, file), "damaged");
    const steps = [...CHANGES, step(5, false)];
    expect(problemOf(() => start(steps))).toMatchObject({ why: "damaged", folder });
    expect(look()).toEqual({ version: 4, said: ["before"] });
    expect(names()).toEqual([copy]);
    expect(readFileSync(join(folder, file), "utf8")).toBe("damaged");
  });

  it("does not advertise a copy damaged between finishing migrations and notifying its owner", () => {
    const { copy } = start(CHANGES);
    const folder = join(backupsFolder(data), copy!);
    const file = join(folder, "files", "blobs", "a.png");
    writeFileSync(file, "damaged");
    expect(problemOf(() => untoldUpdateBackup(data, 4))).toMatchObject({ why: "damaged", folder });
    writeFileSync(file, "picture");
    expect(untoldUpdateBackup(data, 4)?.name).toBe(copy);
  });

  it("checks a damaged original even when only additive steps remain and honors an explicit opt-out", () => {
    const steps = [...CHANGES, step(5, true)];
    expect(() => start(breaksAt(5, steps))).toThrow("does not work here");
    const folder = join(backupsFolder(data), names()[0]!);
    writeFileSync(join(folder, "files", "blobs", "a.png"), "damaged");
    expect(problemOf(() => start(steps))).toMatchObject({ why: "damaged", folder });
    expect(start(steps, { without: true })).toEqual({ copy: undefined, copied: false });
    expect(untoldUpdateBackup(data, 5)).toBeUndefined();
    expect(look().version).toBe(5);
  });

  it("keeps the copy from before the update when some of its steps were taken", () => {
    expect(() => start(breaksAt(5))).toThrow("does not work here");
    const [copy] = names();
    expect(look().version).toBe(4);
    expect(start([...CHANGES, step(5, false)])).toEqual({ copy, copied: false });
    expect(look(join(backupsFolder(data), copy!), "backup.sqlite").version).toBe(2);
    expect(untoldUpdateBackup(data, 5)?.name).toBe(copy);
  });

  it("copies again when the version before was used in between", () => {
    expect(() => start(breaksAt(3))).toThrow("does not work here");
    const [old] = names();
    start(NOW);
    say("a month of use");
    const { copy, copied } = start(CHANGES);
    expect(copied).toBe(true);
    expect(names()).toEqual([copy]);
    expect(copy).not.toBe(old);
    expect(look(join(backupsFolder(data), copy!), "backup.sqlite").said).toEqual(["before", "a month of use"]);
  });

  // Only a step that adds something was taken, so the version before still opens the data and may have been used for weeks.
  it("copies again when the version before could have been used after the update stopped part way", () => {
    expect(() => start(breaksAt(4))).toThrow("does not work here");
    expect(look().version).toBe(3);
    start(NOW);
    say("a month of use");
    const { copy, copied } = start(CHANGES);
    expect(copied).toBe(true);
    expect(names()).toEqual([copy]);
    expect(look(join(backupsFolder(data), copy!), "backup.sqlite").said).toEqual(["before", "a month of use"]);
  });

  // A version that needs no copy of its own has used the data since, so the copy made before is of an earlier day.
  it("copies again after a version in between has started on the data", () => {
    expect(() => start(breaksAt(5))).toThrow("does not work here");
    const [old] = names();
    forgetUnfinishedUpdate(data, CHANGES);
    say("a month of use");
    const { copy, copied } = start([...CHANGES, step(5, false)]);
    expect(copied).toBe(true);
    expect(copy).not.toBe(old);
    expect(look(join(backupsFolder(data), copy!), "backup.sqlite").said).toEqual(["before", "a month of use"]);
  });

  it("does not offer a copy of an earlier day when the update then goes on without one", () => {
    expect(() => start(breaksAt(3))).toThrow("does not work here");
    say("a month of use");
    expect(start(CHANGES, { without: true })).toEqual({ copy: undefined, copied: false });
    expect(untoldUpdateBackup(data, 4)).toBeUndefined();
  });
});
