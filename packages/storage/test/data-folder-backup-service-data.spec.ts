import { execFileSync } from "node:child_process";
import {
  appendFileSync, existsSync, fstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, statfsSync, statSync, symlinkSync,
  truncateSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backUpDataFolder, checkDataFolderBackup, closeDatabase, migrate, openDatabase, restoreDataFolder } from "../src/index.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/** Called after each piece of a file is read, which is when a running service gets to add to it. */
const meanwhile = vi.hoisted(() => ({
  afterRead: undefined as ((file: number) => void) | undefined,
  /** What the disk says is free, instead of what it has. */
  freeBytes: undefined as number | undefined,
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const readSync = ((file: number, ...rest: unknown[]) => {
    const read = (fs.readSync as (...args: unknown[]) => number)(file, ...rest);
    meanwhile.afterRead?.(file);
    return read;
  }) as typeof fs.readSync;
  const statfsSync = ((path: string) => {
    const found = fs.statfsSync(path);
    return meanwhile.freeBytes === undefined ? found : { ...found, bsize: 1, bavail: meanwhile.freeBytes };
  }) as typeof fs.statfsSync;
  return { ...fs, readSync, statfsSync };
});

const AT = "2026-12-24T13:30:05.123Z";
const posix = process.platform !== "win32";

let dir: string;
let data: string;
/** The private folder of one package service, which that service writes as it likes. */
let held: string;

beforeEach(() => {
  // Without a link in it, as macOS has in its temporary folder: the lengths below are counted to the byte.
  dir = realpathSync(mkdtempSync(join(tmpdir(), "clark-backup-service-")));
  data = join(dir, "data");
  held = join(data, "services", "pkg", "facet");
  mkdirSync(held, { recursive: true });
  writeFileSync(join(held, "kept.txt"), "kept");
  writeFileSync(join(data, "identity.json"), JSON.stringify({ nodeId: "node_1", label: "my clark" }));
  const db = openDatabase({ path: join(data, "node.sqlite") });
  migrate(db);
  closeDatabase(db);
});

afterEach(async () => {
  meanwhile.afterRead = undefined;
  meanwhile.freeBytes = undefined;
  // What is nested deeper than a path can say is beyond Node's own removal.
  if (posix) execFileSync("rm", ["-rf", dir]);
  else await removeTestDirectory(dir);
});

const backUp = () => backUpDataFolder({ dataDir: data, into: join(dir, "copies"), now: () => AT });
const putBack = (backup: string) => restoreDataFolder({ backup, dataDir: data, now: () => AT });

/** Make `levels` folders inside one another, each called `name`, with a file at the bottom: from inside, as a service would. */
function nest(folder: string, name: string, levels: number): void {
  execFileSync(process.execPath, ["-e", `
    const fs = require("node:fs");
    process.chdir(${JSON.stringify(folder)});
    for (let level = 0; level < ${String(levels)}; level += 1) { fs.mkdirSync(${JSON.stringify(name)}); process.chdir(${JSON.stringify(name)}); }
    fs.writeFileSync("bottom.txt", "down here");
  `]);
}

/** The copy is made, holds what else there was, can be checked, and can be put back. */
function copiedAllButNamed(): string[] {
  const backup = backUp();
  expect(readFileSync(join(backup.folder, "files", "services", "pkg", "facet", "kept.txt"), "utf8")).toBe("kept");
  expect(checkDataFolderBackup(backup.folder)).toEqual(backup);
  putBack(backup.folder);
  expect(readFileSync(join(held, "kept.txt"), "utf8")).toBe("kept");
  return backup.unread;
}

describe.skipIf(!posix)("what a service keeps and a copy cannot hold", () => {
  it("names a folder nested too deep, and copies the rest", () => {
    // Thousands deep is what runs out of call stack. macOS takes minutes to make and remove such a tree, and there a few
    // hundred already pass both the depth followed and the longest path.
    nest(held, "d", process.platform === "darwin" ? 600 : 5_000);

    const unread = copiedAllButNamed();

    expect(unread).toHaveLength(1);
    expect(unread[0]).toMatch(/^services\/pkg\/facet(\/d)+$/);
  });

  it("names what has a longer path than the disk takes, and what would have one when it is put back", () => {
    nest(held, "n".repeat(250), 20);
    // Fits where it is, and not under the longer path it has while a restore puts it together.
    const limit = process.platform === "darwin" ? 1_023 : 4_095;
    let deep = held;
    while (limit - Buffer.byteLength(deep) > 260) deep = join(deep, "m".repeat(200));
    mkdirSync(deep, { recursive: true });
    const barely = join(deep, "b".repeat(limit - Buffer.byteLength(deep) - 2));
    writeFileSync(barely, "barely");

    const unread = copiedAllButNamed();

    expect(unread.some((path) => path.endsWith("b".repeat(20)))).toBe(true);
    expect(unread.some((path) => path.includes("n".repeat(250)))).toBe(true);
    expect(unread).toHaveLength(2);
  });

  it("names a file larger than the room there is for it, such as one that is all holes", () => {
    const { bavail, bsize } = statfsSync(data);
    writeFileSync(join(held, "holes"), "");
    truncateSync(join(held, "holes"), bavail * bsize * 2);

    const backup = backUp();

    expect(backup.unread).toEqual(["services/pkg/facet/holes"]);
    expect(existsSync(join(backup.folder, "files", "services", "pkg", "facet", "holes"))).toBe(false);
    expect(existsSync(join(backup.folder, "files", "services", "pkg", "facet", "kept.txt"))).toBe(true);
  });

  it("shares what room there is, so that one service cannot crowd out another", () => {
    const megabyte = 1 << 20;
    const hoard = join(data, "services", "hoard", "facet");
    const honest = join(data, "services", "zoo", "facet");
    mkdirSync(hoard, { recursive: true });
    mkdirSync(honest, { recursive: true });
    for (let index = 0; index < 40; index += 1) {
      writeFileSync(join(hoard, `${String(index).padStart(2, "0")}.bin`), "");
      truncateSync(join(hoard, `${String(index).padStart(2, "0")}.bin`), megabyte);
    }
    writeFileSync(join(honest, "diary.bin"), Buffer.alloc(4 * megabyte, "d"));
    // Room for less than the two keep together; a twentieth of it is kept spare.
    meanwhile.freeBytes = 24 * megabyte;

    const { unread, folder } = backUp();

    expect(existsSync(join(folder, "files", "services", "zoo", "facet", "diary.bin"))).toBe(true);
    expect(unread.length).toBeGreaterThan(0);
    expect(unread.every((path) => path.startsWith("services/hoard/"))).toBe(true);
  });

  it("copies a file that is being added to as far as it went when it was opened", () => {
    const growing = join(held, "growing.log");
    const size = 3 * (1 << 20);
    writeFileSync(growing, Buffer.alloc(size, "a"));
    const inode = statSync(growing).ino;
    let added = 0;
    meanwhile.afterRead = (file) => {
      // Enough to tell a copy that stops from one that chases the end, without a copy that never stops.
      if (added < 20 && fstatSync(file).ino === inode) {
        added += 1;
        appendFileSync(growing, Buffer.alloc(1 << 20, "b"));
      }
    };

    const backup = backUp();

    expect(added).toBeGreaterThan(0);
    expect(statSync(join(backup.folder, "files", "services", "pkg", "facet", "growing.log")).size).toBe(size);
    expect(backup.unread).toEqual([]);
  });

  it("names a pipe, which has nothing to copy", () => {
    execFileSync("mkfifo", [join(held, "pipe")]);
    expect(copiedAllButNamed()).toEqual(["services/pkg/facet/pipe"]);
  });
});

/** Only Linux takes a name that is not UTF-8. */
describe.runIf(process.platform === "linux")("names a service writes that are not text", () => {
  const bytes = (start: string, last: number): Buffer => Buffer.concat([Buffer.from(`${held}/${start}`), Buffer.from([last])]);
  const lost = "\uFFFD";

  it("leaves out each one, saying so, beside the name that looks the same", () => {
    writeFileSync(bytes("alone-", 0xff), "x");
    writeFileSync(bytes("file-", 0xff), "x");
    writeFileSync(bytes("file-", 0xfe), "x");
    writeFileSync(join(held, `file-${lost}`), "as written");
    symlinkSync("kept.txt", bytes("link-", 0xff));
    symlinkSync("kept.txt", join(held, `link-${lost}`));
    mkdirSync(bytes("folder-", 0xff));
    writeFileSync(Buffer.concat([bytes("folder-", 0xff), Buffer.from("/inside")]), "x");
    symlinkSync(Buffer.from([0x61, 0xff]), join(held, "leads-nowhere-written"));

    const unread = copiedAllButNamed();

    expect(unread.sort()).toEqual(
      [`alone-${lost}`, `file-${lost}`, `file-${lost}`, `folder-${lost}`, "leads-nowhere-written", `link-${lost}`].map((name) => `services/pkg/facet/${name}`).sort(),
    );
    expect(readFileSync(join(held, `file-${lost}`), "utf8")).toBe("as written");
    expect(readlinkSync(join(held, `link-${lost}`))).toBe("kept.txt");
  });
});
