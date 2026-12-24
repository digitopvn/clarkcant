import { writeFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, opendir, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  desktopCollectionSchema,
  desktopContextStatusSchema,
  desktopDisplaySchema,
  desktopRefusalAnswerSchema,
  desktopWindowSchema,
  regionCaptureRequestSchema,
} from "../../../packages/contracts/src/desktop-context.ts";
import { createDesktopContext, isCaptureRequest, readDesktopContextSettings } from "../src/desktop-context.mjs";
import { createFileWait } from "../src/desktop-file-wait.mjs";
import { describeCapabilities } from "../src/desktop-system.mjs";

/**
 * The desktop context as the page meets it: five separate grants, nothing collected unless somebody asked, and handles
 * that stop working the moment they should. Every answer is read with the contract's own schemas.
 */

const GRANTS = ["read", "capture", "input", "storage", "export"] as const;
const HANDLE = /^dc_[a-f0-9]{32}$/;

let folder: string;
beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "desktop-context-")));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const EDITOR = {
  id: "77", app: "Editor", title: "notes.txt", bounds: { x: 10, y: 10, width: 400, height: 300 }, frame: { x: 10, y: 10, width: 400, height: 300 },
  minimized: false, own: false, sensitive: false,
};

interface Selected {
  ok: boolean;
  refused?: string;
  source?: { app: string; windowId?: string; windowTitle?: string };
  files?: string[];
  folders?: number;
  virtual?: number;
  text?: string;
}

function start(options: { kind?: string; saved?: unknown; ttlMs?: number; permissions?: { screen?: string }; failSave?: boolean; files?: Record<string, unknown>; lookMs?: number } = {}) {
  const log: string[] = [];
  const world = {
    now: Date.parse("2026-01-02T03:04:05.000Z"),
    selection: { ok: true, source: { app: "Files" }, files: [], folders: 0, virtual: 0, text: "" } as Selected,
    known: { inventory: "ok" } as Record<string, string | undefined>,
    agree: true,
    onSelection: undefined as (() => Promise<void> | void) | undefined,
    asked: [] as string[],
    chosen: [] as string[],
    chosenFolder: undefined as string | undefined,
    target: undefined as string | undefined,
    onSaveAs: undefined as (() => Promise<void> | void) | undefined,
    written: [] as [string, string][],
    published: [] as [string, unknown][],
    saved: options.saved,
    pressed: undefined as (() => void) | undefined,
    uncovering: [] as string[][],
    onUncover: undefined as (() => Promise<unknown>) | undefined,
    keyFree: true,
    permissions: options.permissions ?? {},
    windows: [EDITOR],
    confirm: undefined as (() => void) | undefined,
    rules: undefined as { excludedApps: () => readonly string[] } | undefined,
  };
  const context = createDesktopContext({
    clientId: "desktop-test",
    kind: options.kind ?? "windows",
    settings: {
      load: () => world.saved,
      save(settings) {
        if (options.failSave === true) throw new Error("ENOSPC");
        world.saved = JSON.parse(JSON.stringify(settings));
      },
    },
    createSystem: (rules) => {
      world.rules = rules;
      // SAFETY: the four questions the service asks a system, answered from `world`.
      return {
        async inventory() {
          log.push("inventory");
          return { ok: true, plane: "px", windows: world.windows, monitors: [{ x: 0, y: 0, width: 800, height: 600 }] };
        },
        async selection() {
          log.push("selection");
          await world.onSelection?.();
          return world.selection;
        },
        probe: async () => undefined,
        known: () => ({ ...world.known }),
      } as never;
    },
    permissions: () => world.permissions,
    screen: {
      displays: () => [{ id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 }, scaleFactor: 1, rotation: 0 }],
      async picture() {
        log.push("picture");
        const picture = (width: number, height: number): never =>
          ({ width, height, crop: (area: { width: number; height: number }) => picture(area.width, area.height), png: () => Buffer.from("png") }) as never;
        return picture(800, 600);
      },
      conceal: () => () => undefined,
      confirm: async () => {
        world.confirm?.();
        return world.agree;
      },
      pick: async () => ({ displayId: "1", rect: { x: 1, y: 2, width: 30, height: 40 }, scale: 1 }),
      settleMs: 1,
    },
    async askGrant(grant) {
      world.asked.push(grant);
      return world.agree;
    },
    async askUncover(apps) {
      world.uncovering.push([...apps]);
      await world.onUncover?.();
      return world.agree;
    },
    ...(options.files === undefined ? {} : { files: options.files }),
    ...(options.lookMs === undefined ? {} : { wait: createFileWait({ lookMs: options.lookMs, readMs: options.lookMs }) }),
    openFiles: async () => world.chosen,
    openFolder: async () => world.chosenFolder,
    saveAs: async (name) => {
      log.push(`save as ${name}`);
      await world.onSaveAs?.();
      return world.target;
    },
    writeFile: async (path, bytes) => void world.written.push([path, bytes.toString("utf8")]),
    shortcut: {
      register(accelerator, pressed) {
        if (!world.keyFree) return false;
        log.push(`register ${accelerator}`);
        world.pressed = pressed;
        return true;
      },
      unregister(accelerator) {
        log.push(`unregister ${accelerator}`);
        world.pressed = undefined;
      },
    },
    summonShell: () => void log.push("clark in front"),
    publish(channel, payload) {
      if (channel === "desktop:contextChanged") desktopContextStatusSchema.parse(payload);
      else {
        world.published.push([channel, payload]);
        log.push("handed over");
      }
    },
    now: () => world.now,
    ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
    summonWaitMs: 40,
  });
  const allow = async (...grants: string[]) => {
    for (const grant of grants) expect(await context.setGrant({ grant, on: true })).toMatchObject({ ok: true });
  };
  return { world, context, log, allow };
}

/** The items of an answer, read with the contract. */
function items(answer: unknown) {
  const { ok, collection } = answer as { ok: boolean; collection: unknown };
  expect(ok).toBe(true);
  return desktopCollectionSchema.parse(collection).items;
}
const refused = (answer: unknown) => {
  const { refused: code, grant } = desktopRefusalAnswerSchema.parse(answer);
  return grant === undefined ? code : `${code} ${grant}`;
};
async function file(name: string, content = "hello") {
  const path = join(folder, name);
  await writeFile(path, content);
  return path;
}
const flush = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !condition(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(condition()).toBe(true);
};

describe("grants", () => {
  it("start off, all five of them", async () => {
    const { context } = start();
    const { status } = await context.status();
    expect(desktopContextStatusSchema.parse(status).grants).toEqual({ read: false, capture: false, input: false, storage: false, export: false });
  });

  it.each(["read", "capture", "storage", "export"])("turning %s on turns nothing else on", async (grant) => {
    const { context, world } = start();
    const answer = (await context.setGrant({ grant, on: true })) as { status: { grants: Record<string, boolean> } };
    expect(answer.status.grants).toEqual(Object.fromEntries(GRANTS.map((name) => [name, name === grant])));
    expect(world.asked).toEqual([grant]);
  });

  it("stay off when the person says no in the system's dialog", async () => {
    const { context, world } = start();
    world.agree = false;
    expect(refused(await context.setGrant({ grant: "capture", on: true }))).toBe("DECLINED");
    expect((await context.status()).status.grants["capture"]).toBe(false);
  });

  it("offer no input, because nothing here can send any", async () => {
    const { context, world } = start();
    expect(refused(await context.setGrant({ grant: "input", on: true }))).toBe("UNSUPPORTED");
    expect(world.asked).toEqual([]);
    // Not even from a settings file somebody edited.
    expect(readDesktopContextSettings({ version: 1, grants: { input: true, read: true } }).grants).toMatchObject({ input: false, read: true });
  });

  it("are turned off without a question, and that is kept", async () => {
    const { context, world, allow } = start();
    await allow("read");
    world.asked.length = 0;
    await context.setGrant({ grant: "read", on: false });
    expect(world.asked).toEqual([]);
    expect(world.saved).toMatchObject({ version: 1, grants: { read: false } });
  });

  it("are off when the settings file is not one this build wrote", () => {
    for (const saved of [undefined, null, "yes", { version: 2, grants: { read: true } }, { version: 1, grants: { read: "true" } }]) {
      expect(Object.values(readDesktopContextSettings(saved).grants)).toEqual([false, false, false, false, false]);
    }
  });

  it("are taken away even when that cannot be written down, and the answer says it could not", async () => {
    const { context } = start({ saved: { version: 1, grants: { read: true } }, failSave: true });
    expect(await context.setGrant({ grant: "read", on: false })).toEqual({ ok: false, refused: "WRITE_FAILED" });
    expect((await context.status()).status.grants["read"]).toBe(false);
  });

  it("each cover their own thing: every way in is refused by the one that is off", async () => {
    const { context, world } = start({ saved: { version: 1, grants: {}, screenshotFolder: folder } });
    world.chosen = [await file("a.txt")];
    for (const collect of [
      () => context.collectSelection(),
      () => context.pickFiles(),
      () => context.adoptFiles(world.chosen),
      () => context.recentScreenshots(1),
      () => context.chooseScreenshotFolder(),
    ]) {
      expect(refused(await collect())).toBe("GRANT_MISSING read");
    }
    for (const take of [() => context.targets(), () => context.pickRegion(), () => context.captureRegion({})]) {
      expect(refused(await take())).toBe("GRANT_MISSING capture");
    }
  });

  it("decide what may be done with an item: seeing it, keeping it and sending it are three permissions", async () => {
    const { context, world, allow } = start();
    await allow("read");
    world.chosen = [await file("a.png", "picture")];
    const [item] = items(await context.pickFiles());
    const operations = () => items(context.items())[0]?.allowedOperations;
    expect(operations()).toEqual(["preview"]);
    expect(refused(await context.attach(item!.handle))).toBe("GRANT_MISSING storage");
    await allow("export");
    // Sending alone does not include the copy that sending makes on the node.
    expect(operations()).toEqual(["preview"]);
    expect(refused(await context.attach(item!.handle))).toBe("GRANT_MISSING storage");
    await context.setGrant({ grant: "export", on: false });
    await allow("storage");
    expect(operations()).toEqual(["preview", "save"]);
    expect(refused(await context.attach(item!.handle))).toBe("GRANT_MISSING export");
    await allow("export");
    expect(operations()).toEqual(["preview", "attach", "save"]);
    expect(await context.attach(item!.handle)).toEqual({
      ok: true,
      file: { name: "a.png", mimeType: "image/png", contentBase64: Buffer.from("picture").toString("base64") },
    });
  });

  it("forget what they covered when they are turned off, and only that", async () => {
    const { context, world, allow } = start();
    await allow("read", "capture");
    world.chosen = [await file("a.png")];
    const [picked] = items(await context.pickFiles());
    const [region] = items(await context.pickRegion());
    await context.setGrant({ grant: "read", on: false });
    expect(refused(await context.preview(picked!.handle))).toBe("HANDLE_UNKNOWN");
    expect(await context.preview(region!.handle)).toMatchObject({ ok: true });
    await context.setGrant({ grant: "capture", on: false });
    expect(refused(await context.preview(region!.handle))).toBe("HANDLE_UNKNOWN");
  });

  it("count at the moment of the answer: a selection still being read when reading is turned off is dropped", async () => {
    const { context, world, allow } = start();
    await allow("read");
    world.selection = { ...world.selection, text: "private" };
    world.onSelection = async () => void (await context.setGrant({ grant: "read", on: false }));
    expect(refused(await context.collectSelection())).toBe("GRANT_MISSING read");
    expect(items(context.items())).toEqual([]);
  });

  it("stop a picture that is waiting for the person when pictures are turned off", async () => {
    const { context, world, allow, log } = start();
    await allow("capture");
    const { displays } = (await context.targets()) as { displays: { displayId: string; geometryRevision: string }[] };
    world.confirm = () => void context.setGrant({ grant: "capture", on: false });
    const answer = await context.captureRegion({
      space: { kind: "display", displayId: displays[0]!.displayId }, unit: "px", origin: "top-left", scale: 1,
      rect: { x: 0, y: 0, width: 10, height: 10 }, geometryRevision: displays[0]!.geometryRevision,
    });
    expect(refused(answer)).toBe("GRANT_MISSING capture");
    expect(log).not.toContain("picture");
  });
});

describe("summoning Clark with a selection", () => {
  it("looks at nothing until somebody asks", async () => {
    const { context, allow, log } = start({ saved: { version: 1, grants: { read: true, capture: true }, screenshotFolder: folder } });
    await allow("storage");
    await context.status();
    context.items();
    await context.setExcludedApps(["Diary"]);
    await context.setShortcut(false);
    await context.setShortcut(true);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(log.filter((entry) => ["selection", "inventory", "picture"].includes(entry))).toEqual([]);
  });

  it("reads the selection before Clark comes to the front, and hands it over after", async () => {
    const { world, allow, log } = start();
    await allow("read");
    world.selection = { ...world.selection, text: "chosen words" };
    world.pressed?.();
    await flush(() => log.includes("handed over"));
    expect(log.slice(1)).toEqual(["selection", "clark in front", "handed over"]);
    const payload = world.published[0]?.[1];
    expect(items(payload)).toMatchObject([{ kind: "text", source: { via: "selection", app: "Files" } }]);
    expect(JSON.stringify(payload)).not.toContain("chosen words");
  });

  it("does not keep Clark waiting for a system that is slow, and still hands over what it finds", async () => {
    const { world, allow, log } = start();
    await allow("read");
    world.selection = { ...world.selection, text: "late" };
    world.onSelection = () => new Promise((resolve) => setTimeout(resolve, 120));
    world.pressed?.();
    await flush(() => log.includes("handed over"));
    expect(log.slice(-3)).toEqual(["selection", "clark in front", "handed over"]);
    expect(items(world.published[0]?.[1])).toHaveLength(1);
  });

  it("answers a second press with the look that is already under way", async () => {
    const { context, world, allow, log } = start();
    await allow("read");
    world.onSelection = () => new Promise((resolve) => setTimeout(resolve, 20));
    await Promise.all([context.collectSelection(), context.collectSelection()]);
    expect(log.filter((entry) => entry === "selection")).toHaveLength(1);
  });

  it("holds the key only while reading is allowed and the key is wanted", async () => {
    const { context, world, allow } = start();
    expect(world.pressed).toBeUndefined();
    await allow("read");
    expect(world.pressed).toBeDefined();
    await context.setShortcut(false);
    expect(world.pressed).toBeUndefined();
    await context.setShortcut(true);
    expect(world.pressed).toBeDefined();
    await context.setGrant({ grant: "read", on: false });
    expect(world.pressed).toBeUndefined();
  });

  it("says so when another app holds the key", async () => {
    const { context, world, allow } = start();
    world.keyFree = false;
    await allow("read");
    expect((await context.status()).status.shortcut).toMatchObject({ enabled: true, registered: false });
  });

  it("asks macOS again after it said no: that is the only way to learn that the person has allowed it since", async () => {
    const { context, world, allow } = start({ kind: "macos", permissions: { screen: "granted" } });
    await allow("read");
    world.known = { inventory: "ok", selection: "OS_PERMISSION" };
    await context.status();
    expect(world.pressed).toBeDefined();
    world.selection = { ...world.selection, text: "allowed by now" };
    expect(items(await context.collectSelection())).toHaveLength(1);
  });

  it("says why nothing came in", async () => {
    const { context, world, allow } = start();
    await allow("read");
    for (const code of ["NOTHING_SELECTED", "SEVERAL_TABS", "SENSITIVE_SURFACE", "OS_PERMISSION", "HELPER_FAILED"]) {
      world.selection = { ok: false, refused: code };
      expect(refused(await context.collectSelection())).toBe(code);
    }
  });
});

describe("files the person pointed at", () => {
  it("come back as names and handles, never as paths", async () => {
    const { context, world, allow } = start();
    await allow("read");
    const source = { app: "explorer", windowId: "9", windowTitle: "Reports" };
    world.selection = { ...world.selection, source, files: [await file("Q3 report.pdf")] };
    const answer = await context.collectSelection();
    const [item] = items(answer);
    expect(item).toMatchObject({
      clientId: "desktop-test", kind: "file", label: "Q3 report.pdf", mimeType: "application/pdf", sizeBytes: 5, sensitivity: "confidential",
      source: { via: "selection", ...source }, observedAt: "2026-01-02T03:04:05.000Z", ttlMs: 300_000,
    });
    expect(item!.handle).toMatch(HANDLE);
    expect(JSON.stringify(answer)).not.toContain(folder);
  });

  it.runIf(process.platform !== "win32")("say what was left out: folders, key files, links to key files, and more than fit", async () => {
    const { context, world, allow } = start();
    await allow("read");
    const link = join(folder, "innocent.txt");
    await symlink(await file("server.pem"), link);
    await mkdir(join(folder, "sub"));
    const many = await Promise.all(Array.from({ length: 35 }, (_, index) => file(`many-${String(index).padStart(2, "0")}.txt`)));
    const odd = [link, await file("vault.kdbx"), await file("signing.key"), join(folder, "sub"), join(folder, "gone.txt"), "relative.txt"];
    world.selection = { ...world.selection, files: [...odd, ...many], folders: 2, virtual: 1 };
    const answer = (await context.collectSelection()) as { collection: { items: unknown[]; skipped: { reason: string; count: number }[] } };
    expect(answer.collection.items).toHaveLength(26);
    const skipped = Object.fromEntries(answer.collection.skipped.map(({ reason, count }) => [reason, count]));
    expect(skipped).toEqual({ folder: 2, "not-a-file": 4, "too-many": 9, sensitive: 3 });
  });

  it.runIf(process.platform !== "win32")("have a label that cannot read as a path or hide what follows", async () => {
    const { context, world, allow } = start();
    await allow("read");
    world.chosen = [await file("a\\b\u202Egnp.exe")];
    expect(items(await context.pickFiles())[0]?.label).toBe("a_b_gnp.exe");
  });

  it.runIf(process.platform !== "win32")("are refused once they were written to, edited in place, replaced or removed", async () => {
    const { context, world } = start({ saved: { version: 1, grants: { read: true, storage: true, export: true } } });
    const at = 1_700_000_000;
    const changes: [string, (path: string) => Promise<unknown>][] = [
      ["written", (path) => writeFile(path, "HELLO, longer")],
      // The same size and the same time: only the content tells.
      ["edited", async (path) => {
        await writeFile(path, "jello");
        await utimes(path, at, at);
      }],
      ["replaced", async (path) => {
        await writeFile(`${path}.new`, "hello");
        await utimes(`${path}.new`, at, at);
        await rename(`${path}.new`, path);
      }],
      ["removed", (path) => rm(path)],
    ];
    for (const [name, change] of changes) {
      const path = await file(`${name}.txt`);
      await utimes(path, at, at);
      world.chosen = [path];
      const [item] = items(await context.pickFiles());
      expect(await context.attach(item!.handle)).toMatchObject({ ok: true });
      await change(path);
      expect([name, refused(await context.attach(item!.handle))]).toEqual([name, "SOURCE_CHANGED"]);
      expect([name, refused(await context.attach(item!.handle))]).toEqual([name, "HANDLE_UNKNOWN"]);
    }
  });

  it("are refused after their time is up, and forgotten", async () => {
    const { context, world } = start({ saved: { version: 1, grants: { read: true, storage: true, export: true } }, ttlMs: 60_000 });
    world.chosen = [await file("a.txt")];
    const [item] = items(await context.pickFiles());
    world.now += 59_999;
    expect(await context.attach(item!.handle)).toMatchObject({ ok: true });
    world.now += 1;
    expect(refused(await context.attach(item!.handle))).toBe("HANDLE_EXPIRED");
    expect(items(context.items())).toEqual([]);
  });

  it("are refused for a handle nobody was given, or one that was let go", async () => {
    const { context, world, allow } = start();
    await allow("read");
    world.chosen = [await file("a.png")];
    const [item] = items(await context.pickFiles());
    for (const forged of [undefined, 7, "", `dc_${"0".repeat(32)}`, world.chosen[0]]) {
      expect(refused(await context.preview(forged as string))).toBe("HANDLE_UNKNOWN");
    }
    expect(context.release(item!.handle)).toEqual({ ok: true, released: true });
    expect(refused(await context.preview(item!.handle))).toBe("HANDLE_UNKNOWN");
  });

  it("are written where the person says, and the answer names no path", async () => {
    const { context, world, allow, log } = start();
    await allow("read", "storage");
    world.selection = { ...world.selection, text: "some words" };
    const [item] = items(await context.collectSelection());
    expect(refused(await context.save(item!.handle))).toBe("DECLINED");
    world.target = join(folder, "kept.txt");
    expect(await context.save(item!.handle)).toEqual({ ok: true, name: "kept.txt" });
    expect(log).toContain("save as selection.txt");
    expect(world.written).toEqual([[join(folder, "kept.txt"), "some words"]]);
  });
});

describe("saving a copy", () => {
  it.each(["read", "storage"])("writes nothing when %s is taken back while the person chooses where", async (grant) => {
    const { context, world, allow } = start();
    await allow("read", "storage");
    world.selection = { ...world.selection, text: "some words" };
    const [item] = items(await context.collectSelection());
    world.target = join(folder, "kept.txt");
    world.onSaveAs = async () => void (await context.setGrant({ grant, on: false }));
    expect(refused(await context.save(item!.handle))).toBe(`GRANT_MISSING ${grant}`);
    expect(world.written).toEqual([]);
  });

  it("writes nothing when everything was forgotten meanwhile, as when the screen is locked", async () => {
    const { context, world, allow } = start();
    await allow("read", "storage");
    world.selection = { ...world.selection, text: "some words" };
    const [item] = items(await context.collectSelection());
    world.target = join(folder, "kept.txt");
    world.onSaveAs = () => context.forgetAll();
    expect(refused(await context.save(item!.handle))).toBe("HANDLE_UNKNOWN");
    expect(world.written).toEqual([]);
  });
});

describe("the newest screenshots", () => {
  it.runIf(process.platform !== "win32")("are not taken from another folder that was put in the approved one's place", async () => {
    const { context, world, allow } = start();
    await allow("read");
    const approved = join(folder, "shots");
    const other = join(folder, "private");
    await mkdir(approved);
    await mkdir(other);
    await writeFile(join(other, "diary.png"), "picture");
    world.chosenFolder = approved;
    await context.chooseScreenshotFolder();
    await rename(approved, `${approved}-old`);
    await symlink(other, approved);
    expect(refused(await context.recentScreenshots(1))).toBe("NO_FOLDER");
  });

  it.runIf(process.platform !== "win32")("come from the approved folder only, newest first, and nothing below it", async () => {
    const { context, world, allow } = start();
    await allow("read");
    expect(refused(await context.recentScreenshots(2))).toBe("NO_FOLDER");
    await mkdir(join(folder, "older"));
    for (const [name, at] of [["one.png", 100], ["two.PNG", 300], ["three.jpg", 200], ["notes.txt", 900], ["older/new.png", 950]] as const) {
      await utimes(await file(name), at, at);
    }
    await symlink(join(folder, "older/new.png"), join(folder, "zz.png"));
    world.chosenFolder = folder;
    const { status } = (await context.chooseScreenshotFolder()) as { status: { screenshotFolder: string } };
    expect(folder.endsWith(`/${status.screenshotFolder}`)).toBe(true);
    const latest = items(await context.recentScreenshots(2)).map((item) => [item.label, item.source.via]);
    expect(latest).toEqual([["two.PNG", "screenshot-folder"], ["three.jpg", "screenshot-folder"]]);
    for (const count of [0, 13, 1.5, "2"]) expect(refused(await context.recentScreenshots(count as number))).toBe("INVALID_REQUEST");
    await context.forgetScreenshotFolder();
    expect(refused(await context.recentScreenshots(2))).toBe("NO_FOLDER");
  });

  it("can be asked for by how long ago they were taken, and an older one is never brought in their place", async () => {
    const { context, world, allow } = start();
    await allow("read");
    world.chosenFolder = folder;
    await context.chooseScreenshotFolder();
    const minutesAgo = (minutes: number): number => Date.now() / 1_000 - minutes * 60;
    for (const [name, at] of [["old.png", minutesAgo(90)], ["first.png", minutesAgo(5)], ["second.png", minutesAgo(1)]] as const) await utimes(await file(name), at, at);
    const within = (minutes: number, count = 12) => ({ count, withinMs: minutes * 60_000 });
    expect(items(await context.recentScreenshots(within(15))).map((item) => item.label)).toEqual(["second.png", "first.png"]);
    expect(items(await context.recentScreenshots(within(15, 1))).map((item) => item.label)).toEqual(["second.png"]);
    await utimes(join(folder, "first.png"), minutesAgo(60), minutesAgo(60));
    await utimes(join(folder, "second.png"), minutesAgo(60), minutesAgo(60));
    expect(refused(await context.recentScreenshots(within(15)))).toBe("NOTHING_SELECTED");
    for (const minutes of [0, -1, 0.00001, 25 * 60]) expect(refused(await context.recentScreenshots(within(minutes)))).toBe("INVALID_REQUEST");
    await context.setGrant({ grant: "read", on: false });
    expect(refused(await context.recentScreenshots(within(15)))).toBe("GRANT_MISSING read");
  });
});

describe("pictures", () => {
  it("offer windows and displays without Clark's own and without sensitive apps", async () => {
    const { context, world, allow } = start();
    await allow("capture");
    world.windows = [
      { ...EDITOR, id: "1", own: true },
      { ...EDITOR, id: "2", sensitive: true },
      { ...EDITOR, id: "3", app: "", title: "" },
      { ...EDITOR, id: "4", minimized: true },
      EDITOR,
    ];
    const answer = (await context.targets()) as { displays: unknown[]; windows: unknown[] };
    expect(answer.displays.map((display) => desktopDisplaySchema.parse(display).displayId)).toEqual(["1"]);
    expect(answer.windows.map((window) => desktopWindowSchema.parse(window).windowId)).toEqual(["77"]);
  });

  it("come back as a reference with their origin, unit, scale and display", async () => {
    const { context, allow } = start();
    await allow("capture");
    const [item] = items(await context.pickRegion());
    expect(item).toMatchObject({
      kind: "region", label: "30 × 40", mimeType: "image/png", source: { via: "region-capture", displayId: "1" },
      region: { rect: { x: 1, y: 2, width: 30, height: 40 }, unit: "px", origin: "top-left", scale: 1, displaysRead: 1 },
    });
  });

  it("keep the shot they were captured for, and take no other name for one", async () => {
    const { context, allow } = start();
    await allow("capture");
    const shotId = "shot_" + "a1".repeat(16);
    expect(items(await context.pickRegion(shotId))).toMatchObject([{ kind: "region", shotId }]);
    // A rectangle drawn for nothing in particular says so, also when it is listed beside the other.
    expect(items(await context.pickRegion())[0]).not.toHaveProperty("shotId");
    expect(items(context.items()).map((item) => item.shotId)).toEqual([shotId, undefined]);
    for (const name of ["shot_short", "SHOT_" + "a1".repeat(16), 7, null, {}]) {
      expect(refused(await context.pickRegion(name))).toBe("INVALID_REQUEST");
    }
  });

  it("are refused as the system refuses them, before anybody is asked", async () => {
    const denied = start({ kind: "macos", permissions: { screen: "denied" } });
    await denied.allow("capture");
    expect(refused(await denied.context.pickRegion())).toBe("OS_PERMISSION");
    for (const kind of ["wayland", "xwayland", "headless"]) {
      const { context, allow } = start({ kind });
      await allow("capture", "read");
      expect(refused(await context.pickRegion())).toBe("UNSUPPORTED");
      expect(refused(await context.collectSelection())).toBe("UNSUPPORTED");
    }
  });

  it("are not needed for files: those still come in where the compositor shares nothing else", async () => {
    const { context, world, allow } = start({ kind: "wayland" });
    await allow("read");
    world.chosen = [await file("a.txt")];
    expect(items(await context.pickFiles())).toHaveLength(1);
    // No key either: there is nothing for it to read.
    expect(world.pressed).toBeUndefined();
  });

  const rect = { x: 0, y: 0, width: 1, height: 1 };
  const display = { space: { kind: "display", displayId: "1" }, unit: "dip", origin: "top-left", scale: 1, rect, geometryRevision: "r" };
  const page = { kind: "css", windowId: "5", viewport: rect, zoom: 1, basis: "document", scroll: { x: 0, y: 5 } };
  const css = { ...display, unit: "css-px", space: page };
  it.each<[string, unknown, boolean]>([
    ["a rectangle on a display", display, true],
    ["a rectangle in a window", { ...display, space: { kind: "window", windowId: "8" } }, true],
    ["a rectangle on a page", css, true],
    ["CSS pixels on a display", { ...display, unit: "css-px" }, false],
    ["screen pixels on a page", { ...css, unit: "px" }, false],
    ["another origin", { ...display, origin: "center" }, false],
    ["no scale", { ...display, scale: 0 }, false],
    ["no width", { ...display, rect: { ...rect, width: 0 } }, false],
    ["a place that is not a number", { ...display, rect: { ...rect, x: Number.NaN } }, false],
    ["a field nobody defined", { ...display, extra: 1 }, false],
    ["an id that is not one", { ...display, space: { kind: "display", displayId: "../1" } }, false],
    ["an unnamed space", { ...display, space: { kind: "screen" } }, false],
    ["no placement it was planned against", { ...display, geometryRevision: "" }, false],
    ["an impossible zoom", { ...css, space: { ...page, zoom: 11 } }, false],
    ["an unknown basis", { ...css, space: { ...page, basis: "frame" } }, false],
    ["a negative scroll", { ...css, space: { ...page, scroll: { x: -1, y: 0 } } }, false],
    ["bare numbers", { rect }, false],
    ["nothing", null, false],
  ])("are asked for the way the contract says: %s", (_name, request, accepted) => {
    expect(isCaptureRequest(request)).toBe(accepted);
    expect(regionCaptureRequestSchema.safeParse(request).success).toBe(accepted);
  });
});

describe("apps the person keeps out", () => {
  it("are kept, trimmed and without repeats, and reach the system's questions", async () => {
    const { context, world } = start();
    await context.setExcludedApps([" Diary ", "Diary", "Bank"]);
    expect((await context.status()).status.excludedApps).toEqual(["Diary", "Bank"]);
    expect(world.rules?.excludedApps()).toEqual(["Diary", "Bank"]);
    for (const wrong of ["Diary", [""], ["—"], [7], Array.from({ length: 65 }, (_, index) => `app ${index}`)]) {
      expect(refused(await context.setExcludedApps(wrong))).toBe("INVALID_REQUEST");
    }
    expect(world.saved).toMatchObject({ excludedApps: ["Diary", "Bank"] });
  });

  it("are looked at again only after the person agreed in the system's dialog to exactly those", async () => {
    const { context, world } = start();
    const kept = async () => (await context.status()).status.excludedApps;
    await context.setExcludedApps(["Diary", "Bank", "Chat"]);
    // Adding one, or writing one so that it still counts, uncovers nothing and asks nothing.
    await context.setExcludedApps(["diary", "Ban", "Chat", "Mail"]);
    expect(world.uncovering).toEqual([]);

    world.agree = false;
    expect(refused(await context.setExcludedApps(["diary"]))).toBe("DECLINED");
    expect(refused(await context.setExcludedApps([]))).toBe("DECLINED");
    // A longer name keeps out less than the shorter one did.
    expect(refused(await context.setExcludedApps(["diary", "Bank of Somewhere", "Chat", "Mail"]))).toBe("DECLINED");
    expect(world.uncovering).toEqual([["Ban", "Chat", "Mail"], ["diary", "Ban", "Chat", "Mail"], ["Ban"]]);
    expect(await kept()).toEqual(["diary", "Ban", "Chat", "Mail"]);

    world.agree = true;
    expect(await context.setExcludedApps(["diary", "Ban", "Chat"])).toMatchObject({ ok: true, status: { excludedApps: ["diary", "Ban", "Chat"] } });
    expect(world.uncovering.at(-1)).toEqual(["Mail"]);
    expect(world.saved).toMatchObject({ excludedApps: ["diary", "Ban", "Chat"] });
  });

  it("are asked about again when one was added while the dialog was open", async () => {
    const { context, world } = start();
    await context.setExcludedApps(["Diary", "Bank"]);
    world.onUncover = async () => {
      world.onUncover = undefined;
      await context.setExcludedApps(["Diary", "Bank", "Mail"]);
    };
    await context.setExcludedApps(["Diary"]);
    expect(world.uncovering).toEqual([["Bank"], ["Bank", "Mail"]]);
    expect((await context.status()).status.excludedApps).toEqual(["Diary"]);
  });
});

describe("a drive that does not answer", () => {
  /** The real files, except under one folder, where every question waits for good. */
  const silentUnder = (gone: string) => {
    const waiting: string[] = [];
    const unlessGone = <A extends unknown[], T>(ask: (path: string, ...rest: A) => Promise<T>) => (path: string, ...rest: A): Promise<T> => {
      if (!path.startsWith(gone)) return ask(path, ...rest);
      waiting.push(path);
      return new Promise<T>(() => undefined);
    };
    const files = {
      open: unlessGone(open as never), realpath: unlessGone(realpath as never), lstat: unlessGone(lstat as never),
      opendir: unlessGone(opendir as never), stat: unlessGone(stat as never),
    };
    return { files, waiting };
  };
  const GONE = join(tmpdir(), "network-drive-that-is-gone");
  /** Long enough for a file that is there to answer on a busy computer, since only what is gone may run out of it. */
  const A_WHILE = 1_500;

  it("holds up what was brought in only for a while, once for all of it, and leaves out what is on it", async () => {
    const { files, waiting } = silentUnder(GONE);
    const { context, world } = start({ saved: { version: 1, grants: { read: true } }, files, lookMs: A_WHILE });
    const near = join(folder, "near.txt");
    writeFileSync(near, "here");
    world.chosen = [near, join(GONE, "a.txt"), join(GONE, "b.txt"), join(GONE, "c.txt")];
    expect(await context.pickFiles()).toMatchObject({ ok: true, collection: { items: [{ label: "near.txt" }], skipped: [{ reason: "no-answer", count: 3 }] } });
    expect(waiting).toHaveLength(1);
  });

  it("is given up on as a screenshots folder, and is not asked over and over", async () => {
    const { files, waiting } = silentUnder(GONE);
    const { context, world } = start({ saved: { version: 1, grants: { read: true }, screenshotFolder: GONE }, files, lookMs: 30 });
    expect(refused(await context.recentScreenshots(1))).toBe("SOURCE_SILENT");
    world.chosenFolder = GONE;
    expect(refused(await context.chooseScreenshotFolder())).toBe("SOURCE_SILENT");
    // Each question left behind holds one of the few threads files are read with, so there is not a third.
    expect(refused(await context.recentScreenshots(1))).toBe("SOURCE_SILENT");
    expect(waiting).toHaveLength(2);
  });

  it("does not hold up what is done with a thing that was brought in from it before", async () => {
    const path = join(folder, "report-on-a-drive.txt");
    writeFileSync(path, "here at first");
    let gone = false;
    const files = { open: (...args: Parameters<typeof open>) => (gone ? new Promise<never>(() => undefined) : open(...args)), realpath, lstat, opendir, stat };
    const { context, world } = start({ saved: { version: 1, grants: { read: true, storage: true, export: true } }, files, lookMs: A_WHILE });
    world.chosen = [path];
    const brought = await context.pickFiles();
    const handle = (brought as { collection: { items: { handle: string }[] } }).collection.items[0]!.handle;
    gone = true;
    expect(refused(await context.attach(handle))).toBe("SOURCE_SILENT");
    // It may be back in a moment, so it is still offered.
    expect(context.items().collection.items).toHaveLength(1);
  });
});

it("says that a pasted picture is not a file, instead of that it was not understood", async () => {
  const { context } = start({ saved: { version: 1, grants: { read: true } } });
  expect(refused(await context.adoptFiles([""]))).toBe("NO_FILE_BEHIND");
  expect(refused(await context.adoptFiles([]))).toBe("INVALID_REQUEST");
  const near = join(folder, "beside-a-picture.txt");
  writeFileSync(near, "here");
  expect(await context.adoptFiles([near, ""])).toMatchObject({ ok: true, collection: { items: [{ label: "beside-a-picture.txt" }], skipped: [{ reason: "not-a-file", count: 1 }] } });
});

it("reports every system in the contract's words, whatever it answered", () => {
  for (const kind of ["macos", "windows", "x11", "xwayland", "wayland", "headless", "other"]) {
    for (const outcome of [undefined, "ok", "HELPER_FAILED", "OS_PERMISSION"]) {
      const known = { inventory: outcome, selection: outcome, text: outcome };
      for (const screen of ["granted", "denied", "not-determined"]) {
        const capabilities = describeCapabilities({ kind, known, permissions: { screen, accessibility: outcome === "ok" } });
        expect(desktopContextStatusSchema.shape.capabilities.safeParse(capabilities).error).toBeUndefined();
      }
    }
  }
});
