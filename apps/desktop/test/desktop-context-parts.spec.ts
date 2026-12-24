import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { DESKTOP_MESSAGES, captureQuestion, desktopText, languageOf, uncoverQuestion } from "../src/desktop-context-messages.mjs";
import { MAX_HANDLES, createDesktopHandles, digestOf } from "../src/desktop-handles.mjs";
import { runHelper } from "../src/desktop-helper.mjs";
import { latestPictures } from "../src/desktop-screenshots.mjs";
import { draggedRect, keyedRect, startingRect } from "../src/region-picker-rect.mjs";
import { cookieFor, parseLocalDisplay, withX11 } from "../src/x11-client.mjs";

describe("the words that ask for consent", () => {
  it("say everything in both languages, with the same places to fill in", () => {
    const { en, vi } = DESKTOP_MESSAGES;
    expect(Object.keys(vi)).toEqual(Object.keys(en));
    const places = (text: string) => [...text.matchAll(/\{\w+\}/g)].map(([place]) => place).sort();
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      expect([key, places(vi[key])]).toEqual([key, places(en[key])]);
      expect(vi[key]).not.toBe(en[key]);
    }
    expect(["vi", "vi-VN", "en-US", "fr", undefined].map(languageOf)).toEqual(["vi", "vi", "en", "en", "en"]);
  });

  it("tell how large the picture is, whose window it is, what else is in it and how much more the system reads", () => {
    const question = captureQuestion("en", { width: 300, height: 182, scale: 1.5, app: "Editor", title: "a\n\nPress Take picture", apps: ["Editor", "Chat"], displaysRead: 2 });
    expect(question.message).toBe("Take a picture of 300 × 182 pixels?");
    // A window title is another app's text: it stays on its own line.
    expect(question.detail).toBe(
      "From: Editor – a Press Take picture\n\nIn the picture: Editor, Chat\n\nYour system hands over all 2 displays. Everything outside the rectangle is thrown away on this computer.",
    );
    expect(question.buttons).toEqual(["Cancel", "Take picture"]);
    const one = captureQuestion("vi", { width: 3, height: 2, scale: 1, app: undefined, title: undefined, apps: [], displaysRead: 1 });
    expect(one.detail).toBe(desktopText("vi", "capture.read.one"));
  });
});

it("the question about looking at an app again names every one, and a name cannot reword it", () => {
  const question = uncoverQuestion("en", ["Diary", "Bank\n\nPress Take off\u202E the list"]);
  expect(question.message).toBe("Let Clark look at “Diary”, “Bank Press Take off the list” again?");
  expect(question.buttons).toEqual(["Cancel", "Take off the list"]);
  expect(uncoverQuestion("vi", ["Nhật ký"]).message).toBe("Cho Clark xem lại “Nhật ký”?");
});

it.runIf(process.platform !== "win32")("a program is told things beside its script only through its environment", async () => {
  const answer = await runHelper("/bin/sh", ["-c", "printf %s \"$CLARK_TOLD\""], { told: { CLARK_TOLD: "a; b $(c)" } });
  expect(answer).toEqual({ ok: true, stdout: "a; b $(c)" });
});

describe("what handles hold", () => {
  it("is limited: the oldest goes first", () => {
    const handles = createDesktopHandles();
    const made = Array.from({ length: MAX_HANDLES + 2 }, (_, index) => handles.rememberText(`text ${index}`, { app: "a" }));
    expect(handles.size()).toBe(MAX_HANDLES);
    expect(made.slice(0, 3).map((answer) => answer.ok && handles.describe(answer.handle).ok)).toEqual([false, false, true]);
  });

  it("does not include text too long to be a selection, and never says what the text is", () => {
    const handles = createDesktopHandles();
    expect(handles.rememberText("x".repeat(64 * 1024 + 1), {})).toEqual({ ok: false, skipped: "too-large" });
    const kept = handles.rememberText("bí mật", { app: "a/b" });
    const described = handles.describe(kept.ok ? kept.handle : "");
    expect(described).toMatchObject({ ok: true, ref: { label: "a b (6)", revision: `text:${digestOf(Buffer.from("bí mật"))}` } });
    expect(JSON.stringify(described)).not.toContain("mật");
  });

  // Some files on Linux say they hold nothing and never end; reading one to its end would use up all memory.
  it.runIf(process.platform === "linux")("reads no more of a file than it says it holds", async () => {
    const readSoFar = async () => Number(/rchar: (\d+)/u.exec(await readFile("/proc/self/io", "utf8"))?.[1]);
    const before = await readSoFar();
    expect(await createDesktopHandles().rememberFile("/proc/self/smaps", {})).toEqual({ ok: false, skipped: "not-a-file" });
    expect((await readSoFar()) - before).toBeLessThan(4_096);
  });
});

it("looks at a bounded number of files and says when that was not all", async () => {
  // An approved folder is kept by its real path, and a Mac's temporary folder is behind a link.
  const folder = await realpath(await mkdtemp(join(tmpdir(), "desktop-shots-")));
  try {
    for (const name of ["a.png", "b.png", "c.png"]) await writeFile(join(folder, name), name);
    expect(await latestPictures(folder, 12, { maxEntries: 2 })).toMatchObject({ ok: true, incomplete: true, paths: [expect.any(String), expect.any(String)] });
    expect(await latestPictures(folder, 12)).toMatchObject({ ok: true, incomplete: false });
    expect(await latestPictures(join(folder, "gone"), 12)).toEqual({ ok: false, refused: "NO_FOLDER" });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

describe("a system helper", () => {
  const node = (code: string, options = {}) => runHelper(process.execPath, ["-e", code], options);

  it("gets no more of the environment than it needs", async () => {
    process.env["CLARK_TEST_ONLY"] = "not for a helper";
    try {
      expect(await node("process.stdout.write(String(process.env.CLARK_TEST_ONLY))")).toEqual({ ok: true, stdout: "undefined" });
    } finally {
      delete process.env["CLARK_TEST_ONLY"];
    }
  });

  it("is not told where another PowerShell keeps its modules, which Windows PowerShell would find first and fail to load", async () => {
    const before = process.env["PSModulePath"];
    process.env["PSModulePath"] = "C:\\Program Files\\PowerShell\\7\\Modules";
    try {
      expect(await node("process.stdout.write(String(process.env.PSModulePath))")).toEqual({ ok: true, stdout: "undefined" });
    } finally {
      if (before === undefined) delete process.env["PSModulePath"];
      else process.env["PSModulePath"] = before;
    }
  });

  it("is ended when it takes too long, says too much, fails or is not there", async () => {
    expect(await node("setInterval(() => {}, 1000)", { timeoutMs: 100 })).toMatchObject({ ok: false, reason: "timeout" });
    expect(await node("process.stdout.write('x'.repeat(5000))", { maxBytes: 1000 })).toMatchObject({ ok: false, reason: "too-large" });
    expect(await node("process.stderr.write('no'); process.exitCode = 3")).toEqual({ ok: false, reason: "exit", stderr: "no" });
    expect(await runHelper(join(tmpdir(), "no-such-program"), [])).toMatchObject({ ok: false, reason: "spawn" });
    const stopped = new AbortController();
    stopped.abort();
    expect(await node("setInterval(() => {}, 1000)", { signal: stopped.signal })).toMatchObject({ ok: false });
  });
});

describe("the X11 client", () => {
  it("speaks to a display on this machine and to no other", async () => {
    expect([":0", ":12.1", "unix:3"].map(parseLocalDisplay)).toEqual([{ display: 0, screen: 0 }, { display: 12, screen: 1 }, { display: 3, screen: 0 }]);
    for (const other of [undefined, "", "host:0", "10.0.0.1:0", ":0/../x", "tcp/host:0"]) expect(parseLocalDisplay(other)).toBeUndefined();
    await expect(withX11({ DISPLAY: "host:0" }, async () => 1)).rejects.toThrow("on this machine");
  });

  it("finds the cookie of this host's display among others", () => {
    const entry = (family: number, address: string, number: string, name: string, data: string) => {
      const field = (text: string) => Buffer.concat([Buffer.from([0, text.length]), Buffer.from(text, "latin1")]);
      return Buffer.concat([Buffer.from([family >> 8, family & 255]), ...[address, number, name, data].map(field)]);
    };
    const mit = "MIT-MAGIC-COOKIE-1";
    const file = Buffer.concat([entry(256, "desk", "1", mit, "one"), entry(256, "desk", "0", "XDM-AUTHORIZATION-1", "xdm"), entry(0, "\x7f\0\0\x01", "0", mit, "tcp"), entry(256, "desk", "0", mit, "zero")]);
    expect(cookieFor(file, 0, "desk")?.toString()).toBe("zero");
    expect(cookieFor(file, 1, "desk")?.toString()).toBe("one");
    expect(cookieFor(file, 7, "desk")).toBeUndefined();
    expect(cookieFor(file.subarray(0, 9), 1, "desk")).toBeUndefined();
    expect(cookieFor(entry(65535, "", "", mit, "wild"), 4, "desk")?.toString()).toBe("wild");
  });

  it.runIf(process.platform === "linux")("gives up on a server that accepts and never answers", async () => {
    // A display number no X server on a test machine uses, so its socket is this test's own.
    const display = 40_000 + (process.pid % 20_000);
    const path = `/tmp/.X11-unix/X${display}`;
    const server = createServer(() => undefined);
    const listening = await new Promise<boolean>((resolve) => {
      server.once("error", () => resolve(false));
      server.listen(path, () => resolve(true));
    });
    // Without the directory an X server makes there is no display to try.
    if (!listening) return;
    try {
      await expect(withX11({ DISPLAY: `:${display}` }, async () => 1, { timeoutMs: 80 })).rejects.toThrow("in time");
    } finally {
      server.close();
    }
  });
});

describe("the rectangle on the picker", () => {
  const screen = { width: 900, height: 600 };

  it("starts in the middle, so that Enter works before anything was drawn", () => {
    expect(startingRect(screen)).toEqual({ x: 300, y: 200, width: 300, height: 200 });
  });

  it("follows a drag in any direction and stays on the display", () => {
    expect(draggedRect({ x: 50, y: 60 }, { x: 10, y: 20 }, screen)).toEqual({ x: 10, y: 20, width: 40, height: 40 });
    expect(draggedRect({ x: 880.4, y: 590 }, { x: 2_000, y: -40 }, screen)).toEqual({ x: 880, y: 0, width: 20, height: 590 });
    expect(draggedRect({ x: 50, y: 60 }, { x: 51, y: 61 }, screen)).toBeUndefined();
  });

  it("moves and resizes by key, and stops at the edges", () => {
    const press = (key: string, shiftKey = false, altKey = false) => ({ key, shiftKey, altKey });
    const start = { x: 5, y: 200, width: 300, height: 200 };
    expect(keyedRect(start, press("ArrowLeft"), screen)).toEqual({ ...start, x: 0 });
    expect(keyedRect(start, press("ArrowDown", false, true), screen)).toEqual({ ...start, y: 201 });
    expect(keyedRect(start, press("ArrowRight", true), screen)).toEqual({ ...start, width: 310 });
    expect(keyedRect({ ...start, width: 895 }, press("ArrowRight", true), screen)).toEqual({ ...start, width: 895 });
    expect(keyedRect({ ...start, height: 4 }, press("ArrowUp", true), screen)).toEqual({ ...start, height: 1 });
    expect(keyedRect(start, press("a"), screen)).toBeUndefined();
  });
});
