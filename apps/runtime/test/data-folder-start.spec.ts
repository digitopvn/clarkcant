import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, statfsSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { NOTICE_BODY_MAX, nowInstant } from "@clarkcant/contracts";
import {
  backupsFolder, checkDataFolderBackup, currentSchemaVersion, dismissNotificationByKey, holdDataFolderStart, listNotifications, migrate, type Migration, MIGRATIONS, openDatabase,
} from "@clarkcant/storage";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pauseBeforeExit, restoreCommand } from "../src/data-commands.ts";
import { keptWhole, tellAboutDataFolder } from "../src/data-folder-notices.ts";
import { bootRuntime, type Runtime } from "../src/node.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

const MAIN = join(import.meta.dirname, "..", "src", "main.ts");
const LATEST = MIGRATIONS.at(-1)!.version;

/** The last version of Clark whose data this one changes in a way it could not follow. */
const BEFORE = MIGRATIONS.findLast((step) => !step.reversible)!.version - 1;

let dir: string;
let data: string;
let running: Runtime | undefined;

beforeEach(() => {
  // A place every account of the computer can reach, which the temporary folder of a macOS account is not.
  dir = mkdtempSync(process.platform === "win32" ? join(tmpdir(), "clark-start-") : "/tmp/clark-start-");
  chmodSync(dir, 0o755);
  data = join(dir, "data");
});

afterEach(async () => {
  running?.close();
  running = undefined;
  await removeTestDirectory(dir);
});

/** The database as an earlier version of Clark left it. */
function leftBy(version: number): void {
  mkdirSync(data, { mode: 0o700 });
  const db = openDatabase({ path: join(data, "node.sqlite") });
  migrate(db, MIGRATIONS.filter((step) => step.version <= version));
  db.close();
}

function versionNow(): number {
  const db = openDatabase({ path: join(data, "node.sqlite") });
  try {
    return currentSchemaVersion(db);
  } finally {
    db.close();
  }
}

/** Start the node itself, and stop it once it listens. */
async function start(...more: string[]): Promise<{ status: number | null; said: string }> {
  const node = spawn(process.execPath, [MAIN, "--no-env-file", "--data-dir", data, "--port", "0", ...more], { cwd: dir, stdio: ["ignore", "ignore", "pipe"] });
  let said = "";
  node.stderr.setEncoding("utf8").on("data", (text: string) => {
    said += text;
    if (said.includes(" listening on ")) node.kill("SIGTERM");
  });
  const [status] = (await once(node, "close")) as [number | null];
  return { status, said };
}

function inbox(): { title: string; body: string | undefined }[] {
  const db = openDatabase({ path: join(data, "node.sqlite") });
  try {
    const [owner] = db.prepare("SELECT DISTINCT principal_id FROM notifications").all() as { principal_id: string }[];
    return owner === undefined ? [] : listNotifications(db, owner.principal_id).map(({ title, body }) => ({ title, body }));
  } finally {
    db.close();
  }
}

describe("two starts on a folder a restore left half way", () => {
  it("leaves finishing it to the one that holds the folder", () => {
    mkdirSync(data, { mode: 0o700 });
    writeFileSync(join(data, "restore-not-finished.json"), "{}");
    const release = holdDataFolderStart(data);
    try {
      // Reading the mark before its turn, a second start would move the same files as the first.
      expect(() => bootRuntime({ dataDir: data, label: "second" })).toThrow(/in-use/u);
    } finally {
      release();
    }
  });
});

describe("starting on data the version before could not open afterwards", () => {
  it("keeps an interrupted update notice pending when its restore files have since been damaged", async () => {
    leftBy(BEFORE);
    mkdirSync(join(data, "blobs"));
    writeFileSync(join(data, "blobs", "one"), "original");
    bootRuntime({ dataDir: data, label: "before notice" }).close();
    const [name] = readdirSync(backupsFolder(data));
    const blob = join(backupsFolder(data), name!, "files", "blobs", "one");
    writeFileSync(blob, "changed");
    const restart = await start();
    expect(restart.said).toContain("could not record what there is to say about the data folder");
    expect(restart.said).toContain("damaged");
    expect(inbox()).toEqual([]);
    writeFileSync(blob, "original");
    await start();
    expect(inbox().map(({ title }) => title)).toEqual(["Đã sao lưu dữ liệu trước khi cập nhật"]);
  }, 120_000);

  it("backs it up, says so in the log and once to the person, and names the command that leads back", async () => {
    leftBy(BEFORE);
    const { said } = await start();
    const [name] = readdirSync(backupsFolder(data));
    expect(name).toMatch(/^before-update-/u);
    expect(checkDataFolderBackup(join(backupsFolder(data), name!)).schemaVersion).toBe(BEFORE);
    expect(versionNow()).toBe(LATEST);

    const back = restoreCommand(name!, data);
    expect(said).toContain("is backing up");
    expect(said).toContain("đang sao lưu");
    expect(said.split(back)).toHaveLength(3);
    const told = inbox();
    // Where Clark is installed under a home folder, the inbox cannot hold the command and says where Settings has it.
    const shown = keptWhole(back) ? back : "Cài đặt → Trải nghiệm → Sao lưu";
    expect(told).toEqual([{ title: "Đã sao lưu dữ liệu trước khi cập nhật", body: expect.stringContaining(shown) }]);

    const again = await start();
    expect(again.said).not.toContain(name);
    expect(inbox()).toEqual(told);
    expect(readdirSync(backupsFolder(data))).toEqual([name]);
  }, 120_000);

  // A file with no content of its own takes no room here; Windows sets the room aside at once.
  it.skipIf(process.platform === "win32")("stops when there is no room for the backup, and goes on without one when it is told to", async () => {
    leftBy(BEFORE);
    mkdirSync(join(data, "blobs"));
    const huge = join(data, "blobs", "huge");
    writeFileSync(huge, "");
    const { bavail, bsize } = statfsSync(data);
    truncateSync(huge, bavail * bsize * 2);

    const refused = await start();
    expect(refused.status).toBe(2);
    expect(refused.said).toContain("there is not enough room");
    expect(refused.said).toContain("không đủ chỗ trống");
    expect(refused.said).toContain("start Clark once with --update-without-backup");
    expect(refused.said).not.toMatch(/\n\s+at /u);
    expect(versionNow()).toBe(BEFORE);
    expect(existsSync(backupsFolder(data))).toBe(false);

    const allowed = await start("--update-without-backup");
    expect(allowed.said).toContain(" listening on ");
    expect(versionNow()).toBe(LATEST);
    expect(inbox()).toEqual([]);
  }, 120_000);
});

describe("what a start tells the person about the data folder", () => {
  const later: Migration = { version: LATEST + 1, name: "later", reversible: false, up: (db) => db.exec("CREATE TABLE later (id TEXT)") };

  function boot(migrations?: Migration[]): Runtime {
    running?.close();
    running = bootRuntime({ dataDir: data, label: "my clark", ...(migrations === undefined ? {} : { migrations }) });
    return running;
  }
  let made = 0;
  const tell = (runtime: Runtime, inDocker = false): string[] => {
    const log: string[] = [];
    tellAboutDataFolder({ runtime, conductor: { newId: (prefix) => `${prefix}_${String((made += 1))}` } }, (line) => log.push(line), { inDocker });
    return log;
  };
  const notices = (runtime: Runtime) => listNotifications(runtime.db, runtime.identity.ownerPrincipalId);

  it("tells of the backup at the next start when the one that made it was cut off before it could", () => {
    boot();
    boot([...MIGRATIONS, later]);
    // Nothing was told, as when the computer went off here.
    const runtime = boot([...MIGRATIONS, later]);
    tell(runtime);
    tell(runtime);
    expect(notices(runtime)).toHaveLength(1);
    expect(notices(runtime)[0]).toMatchObject({ category: "update", severity: "info" });
  });

  it("leaves a command the inbox could not keep as it is to Settings", () => {
    expect(keptWhole(`run ${"a ".repeat(NOTICE_BODY_MAX)}`)).toBe(false);
    expect(keptWhole("run clarkcant status")).toBe(true);
    // Shaped like a secret, so that the inbox would take it out of the command.
    data = join(dir, ["token", "abcdefgh1234"].join("-"));
    boot();
    const runtime = boot([...MIGRATIONS, later]);
    tell(runtime);
    const [notice] = notices(runtime);
    expect(notice!.body).toContain("Cài đặt → Trải nghiệm → Sao lưu");
    expect(notice!.body).not.toContain("clarkcant backup");
    expect(notice!.body).not.toContain("[redacted]");
    expect(notice!.body!.length).toBeLessThan(NOTICE_BODY_MAX);
  });

  it.skipIf(process.platform === "win32")("says once that other accounts can open the folder, changes nothing itself, and lets the person put it away", () => {
    boot();
    expect(tell(running!)).toEqual([]);
    expect(notices(running!)).toEqual([]);

    chmodSync(data, 0o755);
    const [line, ...rest] = tell(running!);
    expect(line).toContain(`clarkcant status --private --data-dir ${data}`);
    expect(rest).toEqual([]);
    expect(notices(running!)).toMatchObject([{ title: "Tài khoản khác trên máy này mở được dữ liệu của Clark", severity: "warning" }]);
    expect(statSync(data).mode & 0o777).toBe(0o755);
    expect(tell(running!)).toEqual([]);

    // Put away by the person, who shares the folder on purpose.
    dismissNotificationByKey(running!.db, { principalId: running!.identity.ownerPrincipalId, dedupKey: "data-folder-open", at: nowInstant() });
    expect(tell(running!)).toEqual([]);
    expect(notices(running!)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("takes the warning out of the inbox once the folder is closed, and never gives it in a container", () => {
    boot();
    chmodSync(data, 0o755);
    expect(tell(running!, true)).toEqual([]);
    expect(notices(running!)).toEqual([]);
    tell(running!);
    expect(notices(running!)).toHaveLength(1);
    chmodSync(data, 0o700);
    tell(running!);
    expect(notices(running!)).toEqual([]);
  });

  it("gives data whose identity was taken away a new one before it is backed up", () => {
    boot();
    running!.close();
    running = undefined;
    rmSync(join(data, "identity.json"));
    const runtime = boot([...MIGRATIONS, later]);
    const [name] = readdirSync(backupsFolder(data));
    expect(checkDataFolderBackup(join(backupsFolder(data), name!)).schemaVersion).toBe(LATEST);
    expect(currentSchemaVersion(runtime.db)).toBe(LATEST + 1);
  });
});

describe("a start that could not copy the data", () => {
  it("waits before it ends only as a container's own process, and only over a copy that failed after its work", () => {
    const failed = { why: "cannot-copy", detail: "database disk image is malformed" } as const;
    expect(pauseBeforeExit(failed, 1)).toBeGreaterThanOrEqual(10 * 60_000);
    expect(pauseBeforeExit(failed, 4321)).toBe(0);
    expect(pauseBeforeExit({ why: "no-space", folder: "/data/backups", needs: 2, free: 1 }, 1)).toBe(0);
    expect(pauseBeforeExit({ why: "in-use", dataDir: "/data" }, 1)).toBe(0);
  });
});

describe("starting after a restore was cut off", () => {
  it("finishes it before it opens anything, and says so to the log and to the person", async () => {
    leftBy(LATEST);
    await start();
    const kept = join(backupsFolder(data), "before-restore-2026-12-24T15-00-00Z");
    const staged = join(backupsFolder(data), "restoring-2026-12-24T15-00-00Z.partial");
    mkdirSync(staged, { recursive: true });
    mkdirSync(kept);
    // As a kill between the two halves leaves it: the old data has moved out and the new has not moved in.
    for (const name of ["node.sqlite", "identity.json"]) {
      copyFileSync(join(data, name), join(staged, name));
      renameSync(join(data, name), join(kept, name));
    }
    writeFileSync(join(data, "restore-not-finished.json"), JSON.stringify({
      backup: "2026-12-24T13-30-05Z", staged: "backups/restoring-2026-12-24T15-00-00Z.partial",
      before: "backups/before-restore-2026-12-24T15-00-00Z", phase: "moving-in", pid: 0,
    }));
    const { said } = await start();
    expect(said).toContain("was cut off part way");
    expect(said).toContain("bị ngắt giữa chừng");
    expect(existsSync(join(data, "restore-not-finished.json"))).toBe(false);
    expect(inbox().map(({ title }) => title)).toContainEqual(expect.stringMatching(/cut off|bị ngắt/u));
  });

  it("does not start on a folder it cannot make whole", async () => {
    mkdirSync(data, { mode: 0o700 });
    writeFileSync(join(data, "restore-not-finished.json"), JSON.stringify({
      backup: "gone", staged: "backups/restoring-gone.partial", before: "backups/before-restore-gone", phase: "moving-in", pid: 0,
    }));
    const { status, said } = await start();
    expect(status).toBe(2);
    expect(said).toContain("Clark did not start");
    expect(said).toContain("thiếu ");
    expect(said).toContain("backup list --data-dir");
    expect(existsSync(join(data, "node.sqlite"))).toBe(false);
  });
});
