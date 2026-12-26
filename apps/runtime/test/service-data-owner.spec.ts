import {
  chmodSync,
  chownSync,
  lchownSync,
  linkSync,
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

import { giveServiceDataDir, letServiceReadPackage } from "../src/service-data-owner.ts";

/**
 * Giving a service its private folder, and the package it runs, on a node run as root.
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
const permissions = (path: string): number => lstatSync(path).mode & 0o7777;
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

  it.each(["the folder itself", "the package's folder above it"])("hands over nothing that is behind a link: %s", async (where) => {
    // What a restored copy could point anywhere on this machine.
    const elsewhere = join(dir, "elsewhere");
    const target = where === "the folder itself" ? elsewhere : join(elsewhere, "facet");
    mkdirSync(target, { recursive: true, mode: 0o700 });
    const theirs = file(join(target, "kept.json"));
    const services = join(dir, "services");
    mkdirSync(join(services), { mode: 0o700 });
    const linked = where === "the folder itself" ? join(services, "facet") : join(services, "pkg", "facet");
    symlinkSync(elsewhere, where === "the folder itself" ? linked : join(services, "pkg"));

    expect(await giveServiceDataDir(linked, SERVICE)).toContain("behind a link");
    expect([owner(target), owner(theirs)]).toEqual([0, 0]);

    // Given to the service by the person, it needs nothing more and is not spoken of.
    chownSync(target, SERVICE.uid, SERVICE.gid);
    expect(await giveServiceDataDir(linked, SERVICE)).toBeUndefined();
    expect(owner(theirs)).toBe(0);
  });

  it("hands over nothing that has a second name, which may be anywhere on the disk", async () => {
    const secret = file(join(dir, "secret"));
    linkSync(secret, join(folder, "also-secret"));
    const own = file(join(folder, "own"));

    expect(await giveServiceDataDir(folder, SERVICE)).toContain("more than one name");

    expect([owner(secret), owner(folder), owner(own)]).toEqual([0, SERVICE.uid, SERVICE.uid]);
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

  it("hands over what was the service's before Docker remapped its user, and nothing of anybody else", async () => {
    const remapped = { uid: 165534 };
    const kept = file(join(folder, "kept.json"));
    const theirs = file(join(folder, "theirs"));
    chownSync(folder, SERVICE.uid, SERVICE.gid);
    chownSync(kept, SERVICE.uid, SERVICE.gid);
    chownSync(theirs, OTHER, OTHER);

    expect(await giveServiceDataDir(folder, remapped, SERVICE.uid)).toBeUndefined();

    expect([owner(folder), owner(kept), owner(theirs)]).toEqual([remapped.uid, remapped.uid, OTHER]);
  });

  it("changes nothing for a service that runs as root in its container, as under rootless Docker", async () => {
    expect(await giveServiceDataDir(folder, { uid: 0 })).toBeUndefined();
    expect(owner(folder)).toBe(0);
  });

  it("says why, and does not fail the start, when the folder cannot be opened", async () => {
    expect(await giveServiceDataDir(file(join(dir, "not-a-folder")), SERVICE)).toContain("ENOTDIR");
  });
});

describe.runIf(asRoot)("the node's own copy of a package, on a node run as root", () => {
  let cache: string;
  let pkg: string;

  /** As a restore leaves a package: root's own, and closed to everybody else. */
  beforeEach(() => {
    cache = join(dir, "package-cache");
    pkg = join(cache, "local", "notes");
    mkdirSync(join(pkg, "service"), { recursive: true, mode: 0o700 });
    file(join(pkg, "clarkcant.json"));
    file(join(pkg, "service", "run.sh"), 0o700);
  });

  it("is opened to the service's group for reading alone, and to nobody else", async () => {
    const paths = [pkg, join(pkg, "clarkcant.json"), join(pkg, "service"), join(pkg, "service", "run.sh")];
    for (const path of paths) chmodSync(path, lstatSync(path).isDirectory() || path.endsWith(".sh") ? 0o700 : 0o600);
    const around = [cache, join(cache, "local")].map(modeAndGroup);

    expect(await letServiceReadPackage(pkg, cache, SERVICE)).toBeUndefined();

    expect(paths.map(permissions)).toEqual([0o750, 0o640, 0o750, 0o750]);
    expect(paths.map((path) => lstatSync(path).gid)).toEqual(paths.map(() => SERVICE.gid));
    expect(paths.map(owner)).toEqual(paths.map(() => 0));
    expect([cache, join(cache, "local")].map(modeAndGroup)).toEqual(around);
  });

  it("takes away what the group could write, which is the service's group from then on", async () => {
    const paths = [pkg, join(pkg, "clarkcant.json"), join(pkg, "service"), join(pkg, "service", "run.sh")];
    for (const path of paths) chmodSync(path, lstatSync(path).isDirectory() || path.endsWith(".sh") ? 0o770 : 0o660);

    expect(await letServiceReadPackage(pkg, cache, SERVICE)).toBeUndefined();

    expect(paths.map(permissions)).toEqual([0o750, 0o640, 0o750, 0o750]);
  });

  it("is left as it is where the service can read it already", async () => {
    chmodSync(pkg, 0o755);
    chmodSync(join(pkg, "clarkcant.json"), 0o644);
    const before = [pkg, join(pkg, "clarkcant.json")].map(modeAndGroup);

    expect(await letServiceReadPackage(pkg, cache, SERVICE)).toBeUndefined();

    expect([pkg, join(pkg, "clarkcant.json")].map(modeAndGroup)).toEqual(before);
  });

  it("opens nothing that is reached through a link, or has a second name elsewhere", async () => {
    const secret = file(join(dir, "secret"));
    const named = file(join(dir, "named-twice"));
    mkdirSync(join(dir, "elsewhere"), { mode: 0o700 });
    symlinkSync(secret, join(pkg, "to-file"));
    symlinkSync(join(dir, "elsewhere"), join(pkg, "to-folder"));
    linkSync(named, join(pkg, "also-named"));
    const before = [secret, named, join(dir, "elsewhere")].map(modeAndGroup);

    expect(await letServiceReadPackage(pkg, cache, SERVICE)).toContain("second name");

    expect([secret, named, join(dir, "elsewhere")].map(modeAndGroup)).toEqual(before);
  });

  it("is the only package opened: a person's own folder stays as they made it, also behind a link in the cache", async () => {
    const own = join(dir, "own");
    mkdirSync(own, { mode: 0o700 });
    const manifest = file(join(own, "clarkcant.json"));
    symlinkSync(own, join(cache, "local", "linked"));
    const before = [own, manifest].map(modeAndGroup);

    expect(await letServiceReadPackage(own, cache, SERVICE)).toBeUndefined();
    expect(await letServiceReadPackage(join(cache, "local", "linked"), cache, SERVICE)).toBeUndefined();

    expect([own, manifest].map(modeAndGroup)).toEqual(before);
  });
});

describe.skipIf(asRoot)("on a node run as anyone else", () => {
  it("changes nothing, since the service runs as the account that owns the folder", async () => {
    const kept = file(join(folder, "kept.json"));
    const before = [owner(folder), owner(kept)];
    expect(await giveServiceDataDir(folder, SERVICE)).toBeUndefined();
    expect([owner(folder), owner(kept)]).toEqual(before);
  });

  it("changes nothing in a package either", async () => {
    const kept = file(join(folder, "clarkcant.json"));
    const before = modeAndGroup(kept);
    expect(await letServiceReadPackage(folder, dir, SERVICE)).toBeUndefined();
    expect(modeAndGroup(kept)).toEqual(before);
  });
});

/** A job that runs this file for its root cases says so, so it cannot pass by skipping them. */
describe.runIf(process.env.CC_EXPECT_ROOT_NODE === "1")("the run as root this job set up", () => {
  it("is run as root", () => {
    expect(asRoot).toBe(true);
  });
});
