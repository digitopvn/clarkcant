import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { backUpDataFolder, closeDatabase, DataFolderError, migrate, openDatabase, restoreDataFolder } from "../src/index.ts";
import { removeTestDirectory } from "../../../tools/test-cleanup.ts";

/** Called just before anything is opened or listed, which is where a running service gets in between two steps of a copy. */
const meanwhile = vi.hoisted(() => ({ before: undefined as ((path: string) => void) | undefined }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const openSync: typeof fs.openSync = (path, flags, mode) => {
    meanwhile.before?.(String(path));
    return fs.openSync(path, flags, mode);
  };
  const readdirSync = ((path: string, options?: never) => {
    meanwhile.before?.(path);
    return fs.readdirSync(path, options);
  }) as typeof fs.readdirSync;
  return { ...fs, openSync, readdirSync };
});

const AT = "2026-12-24T13:30:05.123Z";
const SECRET = "what only the node may read";

let dir: string;
let data: string;
let outside: string;
/** The private folder of one package service, which that service writes as it likes. */
let held: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clark-backup-links-"));
  data = join(dir, "data");
  outside = join(dir, "outside");
  held = join(data, "services", "pkg", "facet");
  mkdirSync(join(held, "sub"), { recursive: true });
  mkdirSync(outside);
  writeFileSync(join(outside, "note.txt"), SECRET);
  writeFileSync(join(held, "note.txt"), "a note");
  writeFileSync(join(held, "sub", "inner.txt"), "another note");
  writeFileSync(join(outside, "inner.txt"), SECRET);
  writeFileSync(join(data, "identity.json"), JSON.stringify({ nodeId: "node_1", label: "my clark" }));
  const db = openDatabase({ path: join(data, "node.sqlite") });
  migrate(db);
  closeDatabase(db);
});

afterEach(async () => {
  meanwhile.before = undefined;
  await removeTestDirectory(dir);
});

/** Do something once, as the copy (not the count of its size before it) is about to reach a path that ends like this. */
function whenCopyReaches(ending: string, act: () => void): { happened: () => boolean } {
  let done = false;
  const hook = (path: string): void => {
    if (!path.endsWith(ending)) return;
    // Taken away while looking, so that what is read here and what `act` does are not seen as the copy's own.
    meanwhile.before = undefined;
    done = readdirSync(join(dir, "copies")).some((name) => name.endsWith(".partial"));
    if (done) act();
    else meanwhile.before = hook;
  };
  meanwhile.before = hook;
  return { happened: () => done };
}

const backUp = () => {
  mkdirSync(join(dir, "copies"), { recursive: true });
  return backUpDataFolder({ dataDir: data, into: join(dir, "copies"), now: () => AT });
};

/** Every file a folder holds, by its words. Links are not gone through. */
function wordsIn(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return wordsIn(path);
    return entry.isFile() && !entry.name.endsWith(".sqlite") ? [readFileSync(path, "utf8")] : [];
  });
}

/** Making a link on Windows takes a right most accounts do not have. */
describe.skipIf(process.platform === "win32")("a copy of what a running service writes", () => {
  it("does not follow a file that became a link after it was listed", () => {
    const swap = whenCopyReaches("/note.txt", () => {
      rmSync(join(held, "note.txt"));
      symlinkSync(join(outside, "note.txt"), join(held, "note.txt"));
    });

    const backup = backUp();

    expect(swap.happened()).toBe(true);
    expect(wordsIn(join(backup.folder, "files"))).not.toContain(SECRET);
    expect(backup.unread).toEqual(["services/pkg/facet/note.txt"]);
  });

  it("does not go into a folder that became a link after it was listed", () => {
    const swap = whenCopyReaches("/sub", () => {
      renameSync(join(held, "sub"), join(held, "moved"));
      symlinkSync(outside, join(held, "sub"));
    });

    const backup = backUp();

    expect(swap.happened()).toBe(true);
    expect(wordsIn(join(backup.folder, "files"))).not.toContain(SECRET);
  });

  it("does not follow a folder that became a link while its files were being copied", () => {
    const swap = whenCopyReaches("/inner.txt", () => {
      renameSync(join(held, "sub"), join(held, "moved"));
      symlinkSync(outside, join(held, "sub"));
    });

    const backup = backUp();

    expect(swap.happened()).toBe(true);
    expect(wordsIn(join(backup.folder, "files"))).not.toContain(SECRET);
  });

  it.each([
    ["a file", "services/pkg/facet/note.txt", "a note"],
    ["a folder", "services/pkg/facet/sub", "another note"],
  ])("is not put back through %s that is a link inside it", (_what, path, words) => {
    const backup = backUp();
    const inside = join(backup.folder, "files", ...path.split("/"));
    // With the same words behind it, so that only its being a link says anything is wrong.
    const elsewhere = join(dir, "elsewhere");
    if (path.endsWith("sub")) {
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, "inner.txt"), words);
    } else writeFileSync(elsewhere, words);
    rmSync(inside, { recursive: true });
    symlinkSync(elsewhere, inside);
    writeFileSync(join(held, "note.txt"), "written since");

    expect(() => restoreDataFolder({ backup: backup.folder, dataDir: data, now: () => AT })).toThrow(DataFolderError);
    expect(readFileSync(join(held, "note.txt"), "utf8")).toBe("written since");
  });

  it("is not walked through its links when it is put back", () => {
    symlinkSync(outside, join(held, "up"));
    // Two links to their own folder: a walk that follows them has twice as far to go at every step.
    symlinkSync(".", join(held, "a"));
    symlinkSync(".", join(held, "b"));
    const backup = backUp();
    const beyond = realpathSync(outside);
    const reached: string[] = [];
    meanwhile.before = (path) => {
      try {
        if (realpathSync(path).startsWith(beyond)) reached.push(path);
      } catch {
        // Not there yet: a file about to be made.
      }
    };

    restoreDataFolder({ backup: backup.folder, dataDir: data, now: () => AT });

    expect(reached).toEqual([]);
    expect(readlinkSync(join(held, "up"))).toBe(outside);
  });
});

describe.skipIf(process.platform === "win32")("a copy somebody wrote by hand", () => {
  /** A whole copy of this node, with links put in its list. */
  function copyWithLinks(links: { path: string; to: string }[]): string {
    const backup = backUp();
    const manifestPath = join(backup.folder, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { links: unknown[] };
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, links: [...manifest.links, ...links] }));
    return backup.folder;
  }
  const putBack = (backup: string) => restoreDataFolder({ backup, dataDir: data, now: () => AT });
  const linkAt = (path: string): boolean => lstatSync(join(data, path), { throwIfNoEntry: false })?.isSymbolicLink() === true;

  it("puts no link where a service's folder goes, unless the data folder has that very link", () => {
    const planted = ["services/pkg/other", "services/another", "Services/third/facet"];
    const restored = putBack(copyWithLinks(planted.map((path) => ({ path, to: outside }))));

    expect(restored.notLinked).toEqual(planted);
    expect(planted.filter(linkAt)).toEqual([]);
  });

  it("makes again the link a person had in place of a service's folder", () => {
    const disk = join(dir, "other-disk");
    mkdirSync(disk);
    symlinkSync(disk, join(data, "services", "pkg", "kept"));

    const restored = putBack(backUp().folder);

    expect(restored.notLinked).toEqual([]);
    expect(readlinkSync(join(data, "services", "pkg", "kept"))).toBe(disk);
  });

  it("makes no link that leads out of the data folder, unless the data folder has that very link", () => {
    const planted = [
      { path: "logs", to: outside },
      { path: "sessions-out", to: "../outside" },
      // Within by its words, and outside once the first of the two is gone through.
      { path: "one/up", to: ".." },
      { path: "one/two", to: "up/.." },
      // Where a link may already be waiting, or be made later: in the copies themselves, and where a service writes.
      { path: "into-copies", to: "backups/evil/hop" },
      { path: "into-service", to: "services/pkg/facet/hop" },
      { path: "into-locks", to: "Locks/hop" },
    ];
    const restored = putBack(copyWithLinks(planted));

    expect(restored.notLinked).toEqual(["logs", "sessions-out", "one/two", "into-copies", "into-service", "into-locks"]);
    expect(planted.map(({ path }) => path).filter(linkAt)).toEqual(["one/up"]);
  });

  it("makes again a link further down that the person has themselves", () => {
    mkdirSync(join(data, "sessions"), { recursive: true });
    symlinkSync(outside, join(data, "sessions", "archive"));

    const restored = putBack(backUp().folder);

    expect(restored.notLinked).toEqual([]);
    expect(readlinkSync(join(data, "sessions", "archive"))).toBe(outside);
  });

  it.each([
    "web-sessions.seal",
    "Web-Sessions.seal",
    "node.sqlite-wal",
    "browser-profiles/default",
  ])("is refused when it lists what no copy holds: %s", (path) => {
    const folder = copyWithLinks([{ path, to: join(outside, "note.txt") }]);

    expect(() => putBack(folder)).toThrow(DataFolderError);
    expect(readFileSync(join(outside, "note.txt"), "utf8")).toBe(SECRET);
  });

  it.each([
    ["two halves of a character", "x\ud800", "x\udfff/planted"],
    ["half a character and the sign for one that was lost", "x\ud800", "x\ufffd/planted"],
  ])("writes nothing through a link whose name the disk cannot tell from another: %s", (_what, link, below) => {
    const folder = copyWithLinks([{ path: link, to: outside }, { path: below, to: "/etc/hostname" }]);

    expect(() => putBack(folder)).toThrow(DataFolderError);
    expect(readdirSync(outside).sort()).toEqual(["inner.txt", "note.txt"]);
  });

  /** A Mac's disk takes `A` and `a` for one name, which the list in a copy does not. */
  it.runIf(process.platform === "darwin")("writes nothing through a link whose name differs only in case", () => {
    // The first leads within the data folder, so it is made, and the second would then be written through it.
    mkdirSync(join(data, "sessions"), { recursive: true });
    const folder = copyWithLinks([{ path: "Door", to: "sessions" }, { path: "door/planted", to: "kept" }]);

    expect(() => putBack(folder)).toThrow(DataFolderError);
    expect(readdirSync(join(data, "sessions"))).toEqual([]);
  });
});
