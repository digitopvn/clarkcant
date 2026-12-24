import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  allRows, backUpDataFolder, backupsFolder, checkDataFolderBackup, closeDatabase, currentSchemaVersion, dataFolderInUse, DataFolderError,
  findDataFolderBackup, listDataFolderBackups, migrate, MIGRATIONS, openDatabase, restoreDataFolder, type Database, type DataFolderProblem,
} from "../src/index.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

const AT = "2026-12-24T13:30:05.123Z";
const LATER = "2026-12-24T15:00:00.000Z";

let dir: string;
let data: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clark-backup-"));
  data = join(dir, "data");
  mkdirSync(join(data, "blobs", "staging"), { recursive: true });
  mkdirSync(join(data, "sessions"));
  mkdirSync(join(data, "browser-profiles", "task_1"), { recursive: true });
  writeFileSync(join(data, "identity.json"), JSON.stringify({ nodeId: "node_1", label: "my clark", localToken: "not-a-real-one" }));
  writeFileSync(join(data, "blobs", "a.png"), "picture");
  writeFileSync(join(data, "blobs", "staging", "b.part"), "half an upload");
  writeFileSync(join(data, "browser-profiles", "task_1", "Cookies"), "signed in");
  writeFileSync(join(data, "web-sessions.seal"), "seal\n");
  writeFileSync(join(data, "sessions", "one.jsonl"), '{"n":1}\n{"n":2}\n');
  const db = open();
  say(db, "conv_first");
  closeDatabase(db);
});

afterEach(async () => {
  await removeTestDirectory(dir);
});

function open(steps = MIGRATIONS): Database {
  const db = openDatabase({ path: join(data, "node.sqlite") });
  migrate(db, steps);
  return db;
}

function say(db: Database, id: string): void {
  db.prepare("INSERT INTO conversations (conversation_id, home_node_id, created_at, updated_at) VALUES (?,?,?,?)").run(id, "node_1", AT, AT);
}

function conversations(folder = data): string[] {
  const db = openDatabase({ path: join(folder, "node.sqlite") });
  try {
    return allRows<{ conversation_id: string }>(db, "SELECT conversation_id FROM conversations ORDER BY rowid").map((row) => row.conversation_id);
  } finally {
    closeDatabase(db);
  }
}

function problemOf(run: () => unknown): DataFolderProblem | undefined {
  try {
    run();
  } catch (cause) {
    if (cause instanceof DataFolderError) return cause.problem;
    throw cause;
  }
  return undefined;
}

const backUp = (into?: string, at = AT) => backUpDataFolder({ dataDir: data, into, now: () => at });
const putBack = (backup: string) => restoreDataFolder({ backup, dataDir: data, now: () => LATER });

describe("backing up a node's data", () => {
  it("copies the database and the files of a node that is running, and leaves out what must not come back", () => {
    const db = open();
    try {
      say(db, "conv_second");
      const backup = backUp();
      expect(backup).toMatchObject({ name: "2026-12-24T13-30-05Z", folder: join(backupsFolder(data), "2026-12-24T13-30-05Z"), unread: [] });
      expect(checkDataFolderBackup(backup.folder)).toEqual(backup);
      expect(readdirSync(join(backup.folder, "files")).sort()).toEqual(["blobs", "identity.json", "sessions"]);
      expect(readdirSync(join(backup.folder, "files", "blobs"))).toEqual(["a.png"]);
      expect(listDataFolderBackups(data)).toEqual([backup]);
    } finally {
      closeDatabase(db);
    }
  });

  it("keeps two copies of one second apart, and never copies earlier copies into a new one", () => {
    const first = backUp();
    const second = backUp();
    expect(second.name).toBe("2026-12-24T13-30-05Z-2");
    expect(second.bytes).toBe(first.bytes);
  });

  it("drops the line of a session that was being written", () => {
    writeFileSync(join(data, "sessions", "one.jsonl"), '{"n":1}\n{"n":2');
    const backup = backUp();
    expect(readFileSync(join(backup.folder, "files", "sessions", "one.jsonl"), "utf8")).toBe('{"n":1}\n');
    expect(checkDataFolderBackup(backup.folder)).toEqual(backup);
  });

  it.skipIf(process.platform === "win32")("is readable by its owner alone, and keeps links as links", () => {
    symlinkSync("../blobs/a.png", join(data, "sessions", "picture"));
    const backup = backUp(join(dir, "elsewhere"));
    expect(statSync(backup.folder).mode & 0o077).toBe(0);
    for (const file of ["manifest.json", "backup.sqlite", join("files", "identity.json"), join("files", "blobs", "a.png")]) {
      expect(statSync(join(backup.folder, file)).mode & 0o077, file).toBe(0);
    }
    rmSync(data, { recursive: true });
    putBack(backup.folder);
    expect(readFileSync(join(data, "sessions", "picture"), "utf8")).toBe("picture");
  });

  it("refuses a folder that holds no node, and a place inside the data that would be copied into itself", () => {
    expect(problemOf(() => backUpDataFolder({ dataDir: join(dir, "nothing"), now: () => AT }))).toMatchObject({ why: "no-data" });
    expect(existsSync(join(dir, "nothing"))).toBe(false);
    expect(problemOf(() => backUp(join(data, "sessions", "copies")))).toMatchObject({ why: "inside-data" });
  });

  it("leaves nothing that looks like a copy when it cannot finish", () => {
    writeFileSync(join(data, "identity.json"), "not json");
    expect(problemOf(() => backUp())).toMatchObject({ why: "cannot-copy" });
    expect(readdirSync(backupsFolder(data))).toEqual([]);
  });
});

describe("putting a copy back", () => {
  it("brings back what was copied and keeps what was there as a data folder of its own", () => {
    const backup = backUp();
    const db = open();
    say(db, "conv_after");
    closeDatabase(db);
    writeFileSync(join(data, "blobs", "later.png"), "later");

    const restored = putBack(findDataFolderBackup(data, backup.name));

    expect(conversations()).toEqual(["conv_first"]);
    expect(existsSync(join(data, "blobs", "later.png"))).toBe(false);
    // Without this file the node knows it is a copy, and signs every browser out.
    expect(existsSync(join(data, "web-sessions.seal"))).toBe(false);
    expect(conversations(restored.before)).toEqual(["conv_first", "conv_after"]);
    expect(readFileSync(join(restored.before ?? "", "blobs", "later.png"), "utf8")).toBe("later");
    expect(listDataFolderBackups(data)).toEqual([backup]);
    expect(readdirSync(backupsFolder(data)).sort()).toEqual(["2026-12-24T13-30-05Z", "before-restore-2026-12-24T15-00-00Z"]);
  });

  it("goes back past an update that moved the database forward", () => {
    rmSync(join(data, "node.sqlite"));
    closeDatabase(open(MIGRATIONS.slice(0, 47)));
    const backup = backUp();
    closeDatabase(open());

    putBack(backup.folder);

    const db = openDatabase({ path: join(data, "node.sqlite") });
    expect(currentSchemaVersion(db)).toBe(47);
    closeDatabase(db);
  });

  it("works in a data folder that is empty or not there yet", () => {
    const backup = backUp(join(dir, "elsewhere"));
    rmSync(data, { recursive: true });
    expect(putBack(backup.folder).before).toBeUndefined();
    expect(conversations()).toEqual(["conv_first"]);
  });

  it("puts a copy back over a database that is damaged", () => {
    const backup = backUp();
    writeFileSync(join(data, "node.sqlite"), "not a database at all, only words in a file");
    putBack(backup.folder);
    expect(conversations()).toEqual(["conv_first"]);
  });

  it("refuses while a node in another process has the data open, and changes nothing", async () => {
    const backup = backUp();
    const node = spawn(process.execPath, ["-e", `
      const db = new (require("node:sqlite").DatabaseSync)(${JSON.stringify(join(data, "node.sqlite"))});
      db.exec("PRAGMA journal_mode = WAL"); db.prepare("SELECT COUNT(*) FROM conversations").get();
      process.stdout.write("open"); process.stdin.on("data", () => process.exit(0));
    `], { stdio: ["pipe", "pipe", "ignore"] });
    try {
      await once(node.stdout, "data");
      expect(dataFolderInUse(data)).toBe(true);
      expect(problemOf(() => putBack(backup.folder))).toMatchObject({ why: "in-use", dataDir: data });
      expect(readdirSync(backupsFolder(data))).toEqual([backup.name]);
    } finally {
      node.stdin.end("stop");
      await once(node, "exit");
    }
    expect(dataFolderInUse(data)).toBe(false);
    expect(conversations()).toEqual(["conv_first"]);
  });

  it.each([
    ["a file that changed", (folder: string) => writeFileSync(join(folder, "files", "blobs", "a.png"), "altered"), /blobs\/a\.png/],
    ["a file that is gone", (folder: string) => rmSync(join(folder, "files", "blobs", "a.png")), /blobs\/a\.png/],
    ["a database cut short", (folder: string) => writeFileSync(join(folder, "backup.sqlite"), "SQLite format 3"), /digest/],
    ["a name that points outside", (folder: string) => {
      const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8")) as { files: { path: string }[] };
      manifest.files[0]!.path = "../../outside";
      writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest));
    }, /outside/],
  ] as const)("refuses %s, and leaves the data as it was", (_what, damage, said) => {
    const backup = backUp();
    damage(backup.folder);
    const problem = problemOf(() => putBack(backup.folder));
    expect(problem).toMatchObject({ why: "damaged" });
    expect(problem?.why === "damaged" ? problem.problems.join("\n") : "").toMatch(said);
    expect(conversations()).toEqual(["conv_first"]);
    expect(existsSync(join(data, "web-sessions.seal"))).toBe(true);
  });

  it("refuses a copy only a newer version can open, before anything moves", () => {
    const version = MIGRATIONS.at(-1)!.version + 1;
    closeDatabase(open([...MIGRATIONS, { version, name: "later", reversible: false, up: (db) => db.exec("CREATE TABLE later (id TEXT)") }]));
    const backup = backUp();
    expect(problemOf(() => putBack(backup.folder))).toEqual({ why: "newer", found: version, supported: version - 1 });
    expect(readdirSync(backupsFolder(data))).toEqual([backup.name]);
  });

  it("says that a folder is not a copy", () => {
    expect(problemOf(() => putBack(data))).toEqual({ why: "not-found", folder: data });
  });
});
