import {
  chmodSync,
  chownSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { giveServiceDataDir } from "../src/service-data-owner.ts";

/**
 * Giving a service its private folder on a node run as root.
 *
 * Only root can make files another account's, so what changes owner is checked where the suite runs as root on Linux
 * (CI runs this file that way in a step of its own); as anyone else, what is checked is that nothing changes.
 */

const asRoot = process.platform === "linux" && process.getuid?.() === 0;
const SERVICE = { uid: 65534, gid: 65534 };
const OTHER = 4242;

let dir: string;
let folder: string;

const owner = (path: string): number => lstatSync(path).uid;
const modeAndGroup = (path: string): [number, number] => [lstatSync(path).mode, lstatSync(path).gid];

function file(path: string, mode = 0o600): string {
  writeFileSync(path, "x", { mode });
  return path;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cc-service-owner-"));
  folder = join(dir, "facet");
  mkdirSync(folder, { mode: 0o700 });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe.runIf(asRoot)("on a node run as root", () => {
  it("gives the folder and everything root has in it to the service, changing no mode or group", async () => {
    mkdirSync(join(folder, "nested"), { mode: 0o700 });
    const paths = [folder, file(join(folder, "kept.json")), join(folder, "nested"), file(join(folder, "nested", "deep"), 0o640)];
    const before = paths.map(modeAndGroup);
    const record = file(`${folder}.source.json`);

    expect(await giveServiceDataDir(folder, SERVICE)).toBeUndefined();

    expect(paths.map(owner)).toEqual(paths.map(() => SERVICE.uid));
    expect(paths.map(modeAndGroup)).toEqual(before);
    // Nothing beside the folder: whose it is stays the node's own record, and the folder above it the node's.
    expect([owner(record), owner(dir)]).toEqual([0, 0]);
  });

  it("follows no link a service left inside, so what a link points to keeps its owner", async () => {
    const secret = file(join(dir, "secret"));
    mkdirSync(join(dir, "elsewhere"));
    const inElsewhere = file(join(dir, "elsewhere", "theirs"));
    symlinkSync(secret, join(folder, "to-file"));
    symlinkSync(join(dir, "elsewhere"), join(folder, "to-folder"));

    expect(await giveServiceDataDir(folder, SERVICE)).toBeUndefined();

    expect([owner(secret), owner(join(dir, "elsewhere")), owner(inElsewhere)]).toEqual([0, 0, 0]);
    expect([owner(join(folder, "to-file")), owner(join(folder, "to-folder"))]).toEqual([SERVICE.uid, SERVICE.uid]);
  });

  it("goes through a link that is the folder itself, as when a person keeps the data on another disk", async () => {
    const kept = file(join(folder, "kept.json"));
    const linked = join(dir, "linked");
    symlinkSync(folder, linked);

    expect(await giveServiceDataDir(linked, SERVICE)).toBeUndefined();

    expect([owner(folder), owner(kept), owner(linked)]).toEqual([SERVICE.uid, SERVICE.uid, 0]);
  });

  it("leaves what another account owns, inside the folder and as the folder itself", async () => {
    const theirs = file(join(folder, "theirs"));
    const theirLink = join(folder, "their-link");
    symlinkSync(theirs, theirLink);
    chownSync(theirs, OTHER, OTHER);
    lchownSync(theirLink, OTHER, OTHER);
    expect(await giveServiceDataDir(folder, SERVICE)).toBeUndefined();
    expect([owner(folder), owner(theirs), owner(theirLink)]).toEqual([SERVICE.uid, OTHER, OTHER]);

    chownSync(folder, OTHER, OTHER);
    chmodSync(folder, 0o755);
    const roots = file(join(folder, "roots"));
    expect(await giveServiceDataDir(folder, SERVICE)).toContain(`belongs to user ${String(OTHER)}`);
    expect([owner(folder), owner(roots)]).toEqual([OTHER, 0]);
  });

  it("changes nothing for a service that runs as root in its container, as under rootless Docker", async () => {
    expect(await giveServiceDataDir(folder, { uid: 0 })).toBeUndefined();
    expect(owner(folder)).toBe(0);
  });

  it("says why, and does not fail the start, when the folder cannot be opened", async () => {
    expect(await giveServiceDataDir(file(join(dir, "not-a-folder")), SERVICE)).toContain("ENOTDIR");
  });
});

describe.skipIf(asRoot)("on a node run as anyone else", () => {
  it("changes nothing, since the service runs as the account that owns the folder", async () => {
    const kept = file(join(folder, "kept.json"));
    const before = [owner(folder), owner(kept)];
    expect(await giveServiceDataDir(folder, SERVICE)).toBeUndefined();
    expect([owner(folder), owner(kept)]).toEqual(before);
  });
});

/** A job that runs this file for its root cases says so, so it cannot pass by skipping them. */
describe.runIf(process.env.CC_EXPECT_ROOT_NODE === "1")("the run as root this job set up", () => {
  it("is run as root", () => {
    expect(asRoot).toBe(true);
  });
});
