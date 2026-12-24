import { runInNewContext } from "node:vm";

import { describe, expect, it, vi } from "vitest";

import { SENSITIVE_APPS, createDesktopSystem, describeCapabilities, isSensitiveApp } from "../src/desktop-system.mjs";
import { INVENTORY_SCRIPT as MACOS_INVENTORY, SELECTION_SCRIPT as MACOS_SELECTION, readMacosInventory, readMacosSelection } from "../src/desktop-system-macos.mjs";
import { INVENTORY_SCRIPT as WINDOWS_INVENTORY, KEPT_OUT_VARIABLE, readWindowsInventory, readWindowsSelection, selectionScript } from "../src/desktop-system-windows.mjs";

/**
 * What each operating system answers, and what is made of it.
 *
 * The Windows output below was printed by the scripts' own output stage in PowerShell 7 on Linux, over stand-ins for the
 * windows and the Shell. The macOS scripts run here, over stand-ins for the system's objects. Neither has run on its own
 * system: that needs a Windows machine and a Mac. X11 is also checked for real, by the desktop self-check.
 */

const WINDOWS_WINDOWS =
  '{"front":"131820","windows":[{"app":"explorer","pid":22433,"y":-200,"w":900,"id":"131820","x":-1920,"title":"Báo cáo \\"Q3\\"","h":700,"min":false},{"app":"KeePassXC","pid":900,"y":0,"w":300,"id":"77","x":0,"title":"Vault","h":200,"min":false},{"app":"electron","pid":4242,"y":0,"w":500,"id":"88","x":0,"title":"clarkcant","h":400,"min":true}],"monitors":[{"x":0,"y":0,"h":1200,"w":1920},{"x":-1920,"y":-200,"h":1080,"w":1920}]}\r\n';
const EXPLORER =
  '{"tabs":1,"kind":"explorer","front":{"title":"Báo cáo \\"Q3\\"","id":"131820","app":"explorer","pid":22433},"text":"","secret":false,"items":[{"path":"C:\\\\Users\\\\Someone\\\\a b.pdf","file":true,"folder":false},{"path":"C:\\\\Users\\\\Someone\\\\Sub","file":true,"folder":true},{"path":"::{645FF040-5081-101B-9F08-00AA002F954E}","file":false,"folder":false}]}\r\n';
const TWO_TABS = '{"tabs":2,"kind":"explorer","front":{"title":"Sub","id":"131820","app":"explorer","pid":22433},"text":"","secret":false,"items":[]}\r\n';
const PASSWORD = '{"tabs":0,"kind":"text","front":{"title":"Sign in","id":"5","app":"chrome","pid":7},"text":"","secret":true,"items":[]}\r\n';
const TEXT = '{"tabs":0,"kind":"text","front":{"title":"a.ts","id":"5","app":"Code","pid":7},"text":"const a = 1;","secret":false,"items":[]}\r\n';
const NOTHING = '{"tabs":0,"kind":"none","front":null,"text":"","secret":false,"items":[]}\r\n';

const answering = (stdout: string) => vi.fn(async (..._call: unknown[]) => ({ ok: true as const, stdout }));
const windows = (stdout: string, extra = {}) => {
  const run = answering(stdout);
  return { run, system: createDesktopSystem({ session: { kind: "windows" }, ownPid: 4242, env: { SystemRoot: "D:\\Win" }, run, ...extra }) };
};

describe("Windows", () => {
  it("lists windows front to back in screen pixels, with the monitors, and marks Clark's own and the sensitive ones", async () => {
    const { system, run } = windows(WINDOWS_WINDOWS);
    const answer = await system.inventory();
    expect(answer).toMatchObject({
      ok: true, plane: "px", front: "131820",
      monitors: [{ x: 0, y: 0, width: 1920, height: 1200 }, { x: -1920, y: -200, width: 1920, height: 1080 }],
      windows: [
        { id: "131820", app: "explorer", title: 'Báo cáo "Q3"', bounds: { x: -1920, y: -200, width: 900, height: 700 }, own: false, sensitive: false, minimized: false },
        { id: "77", own: false, sensitive: true },
        { id: "88", own: true, minimized: true },
      ],
    });
    expect(run.mock.calls[0]?.slice(0, 2)).toEqual(["D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe", ["-NoProfile", "-NonInteractive", "-Sta", "-Command", WINDOWS_INVENTORY]]);
  });

  it("gives up the whole list when one entry cannot be read: that window could be the one in the way", () => {
    const answer = JSON.parse(WINDOWS_WINDOWS);
    answer.windows[1].w = null;
    expect(readWindowsInventory(JSON.stringify(answer))).toBeUndefined();
    for (const stdout of ["", "null", "[]", "Add-Type : Access is denied.", '{"windows":[],"monitors":[]}']) expect(readWindowsInventory(stdout)).toBeUndefined();
  });

  it("reads the files selected in Explorer, and counts folders and things with no file behind them", async () => {
    expect(await windows(EXPLORER).system.selection()).toEqual({
      ok: true, source: { app: "explorer", windowId: "131820", windowTitle: 'Báo cáo "Q3"' },
      files: ["C:\\Users\\Someone\\a b.pdf"], folders: 1, virtual: 1, text: "",
    });
  });

  it("reads selected text, and refuses to guess between tabs or to read a password", async () => {
    expect(await windows(TEXT).system.selection()).toMatchObject({ ok: true, text: "const a = 1;", files: [], source: { app: "Code" } });
    expect(await windows(TWO_TABS).system.selection()).toEqual({ ok: false, refused: "SEVERAL_TABS" });
    expect(await windows(PASSWORD).system.selection()).toEqual({ ok: false, refused: "SENSITIVE_SURFACE" });
    expect(await windows(NOTHING).system.selection()).toEqual({ ok: false, refused: "NOTHING_SELECTED" });
    expect(await windows("oops").system.selection()).toEqual({ ok: false, refused: "HELPER_FAILED" });
  });

  it("takes a zip file as a file, which the Shell also calls a folder", () => {
    // `SFGAO_FOLDER` and `SFGAO_STREAM` are both set on one, so the script asks whether there is a file at the path.
    expect(selectionScript(4242)).toContain("folder=([bool]$_.IsFolder -and -not [IO.File]::Exists([string]$_.Path))");
  });

  it("says that icons on the desktop cannot be read, not that nothing is selected", async () => {
    for (const kind of ["Progman", "WorkerW"]) expect(selectionScript(4242)).toContain(`$at.kind -eq '${kind}'`);
    const desktop = '{"tabs":0,"kind":"desktop","front":{"title":"Program Manager","id":"65552","app":"explorer","pid":7},"text":"","secret":false,"items":[]}\r\n';
    expect(await windows(desktop).system.selection()).toEqual({ ok: false, refused: "UNSUPPORTED" });
  });

  it("gives nothing from an app the person keeps out", async () => {
    expect(await windows(TEXT, { excludedApps: () => ["code"] }).system.selection()).toEqual({ ok: false, refused: "SENSITIVE_SURFACE" });
  });

  it("tells the script which apps are kept out, as data beside it, and has it look at the name before anything selected", async () => {
    const told: (Record<string, string> | undefined)[] = [];
    const system = createDesktopSystem({
      session: { kind: "windows" }, ownPid: 4242, excludedApps: () => ["Mã Độc; calc", "Diary"],
      run: (async (_file: string, args: string[], options: { told?: Record<string, string> }) => {
        told.push(options.told);
        expect(args.join(" ")).not.toMatch(/mãđộccalc|diary|keepass/iu);
        return { ok: true, stdout: JSON.stringify({ front: { id: "7", pid: 9, app: "Diary", title: "" }, kind: "none", tabs: 0, items: [], text: "", secret: true }) };
      }) as never,
    });
    expect(await system.selection()).toEqual({ ok: false, refused: "SENSITIVE_SURFACE" });
    const names = told[0]?.[KEPT_OUT_VARIABLE]?.split(" ") ?? [];
    expect(names).toEqual([...SENSITIVE_APPS, "mãđộccalc", "diary"]);
    // Letters and digits only, so a name can neither end the list nor say anything else to the program.
    expect(names.every((name) => /^[\p{L}\p{N}]+$/u.test(name))).toBe(true);

    const script = selectionScript(4242);
    const judged = script.indexOf(`$env:${KEPT_OUT_VARIABLE}`);
    expect(judged).toBeGreaterThan(0);
    for (const reads of ["Shell.Application", "SelectedItems", "FocusedElement", "GetSelection"]) {
      expect(script.indexOf(reads), reads).toBeGreaterThan(judged);
    }
    // What is read stands in the other branches of the same question.
    expect(script).toMatch(/if\(\$keptOut\.Count -gt 0\)\{\s*\$answer\.secret=\$true\s*\} elseif/u);
  });

  it("sends a script that holds no double quote, nothing but a number from outside, and no way to change anything", () => {
    for (const script of [WINDOWS_INVENTORY, selectionScript(4242)]) {
      expect(script).not.toContain('"');
      expect(script).not.toMatch(/SendKeys|Clipboard|Set-Content|Out-File|Remove-Item|Invoke-Expression|Invoke-WebRequest|SetForegroundWindow/i);
    }
    expect(selectionScript("1; calc" as unknown as number)).toContain("$own=NaN");
    expect(readWindowsSelection(EXPLORER)).toBeDefined();
  });
});

/** The system objects the two macOS scripts ask, over a made-up desktop. */
function runOnMac(script: string, desk: { front: number; names: Record<number, [string, string]>; windows: Record<string, unknown>[]; finder?: string[]; focused?: Record<string, unknown> }, argv: string[] = []) {
  const wrap = (value: unknown) => ({ unwrapped: value });
  const $ = {
    CGWindowListCopyWindowInfo: (options: number, relativeTo: number) => {
      expect([options, relativeTo]).toEqual([17, 0]);
      return desk.windows;
    },
    NSWorkspace: { sharedWorkspace: { frontmostApplication: { processIdentifier: desk.front } } },
    NSRunningApplication: {
      runningApplicationWithProcessIdentifier: (pid: number) => ({ localizedName: wrap(desk.names[pid]?.[0]), bundleIdentifier: wrap(desk.names[pid]?.[1]) }),
    },
  };
  const ObjC = { import: () => undefined, castRefToObject: (ref: unknown) => ref, deepUnwrap: (value: unknown) => value, unwrap: (value: { unwrapped: unknown }) => value.unwrapped };
  const asked: string[] = [];
  const Application = (name: string) => {
    asked.push(name);
    if (name === "Finder") return { selection: () => (desk.finder ?? []).map((url) => ({ url: () => url })) };
    const byName = (attribute: string) => ({
      value: () => {
        if (!(attribute in (desk.focused ?? {}))) throw new Error("no such attribute");
        return desk.focused?.[attribute];
      },
    });
    return { applicationProcesses: { whose: () => [{ attributes: { byName: () => ({ value: () => ({ attributes: { byName } }) }) } }] } };
  };
  const stdout = runInNewContext(`${script}; run(argv)`, { $, ObjC, Application, argv, JSON, String, Number }) as string;
  return { stdout, asked };
}

const macWindow = (id: number, pid: number, name: string, bounds: [number, number, number, number], extra = {}) => ({
  kCGWindowNumber: id, kCGWindowOwnerPID: pid, kCGWindowOwnerName: name, kCGWindowLayer: 0, kCGWindowAlpha: 1,
  kCGWindowBounds: { X: bounds[0], Y: bounds[1], Width: bounds[2], Height: bounds[3] }, ...extra,
});
const MAC = {
  front: 20,
  names: { 20: ["Finder", "com.apple.finder"], 30: ["Notes", "com.apple.Notes"], 4242: ["Electron", "com.github.Electron"] } as Record<number, [string, string]>,
  windows: [macWindow(9, 20, "Finder", [-1440, 25, 800, 500], { kCGWindowName: "Reports" }), macWindow(8, 30, "Notes", [0, 25, 600, 400]), macWindow(7, 30, "Notes", [0, 0, 10, 10], { kCGWindowAlpha: 0 })],
};

describe("macOS", () => {
  it("lists windows in points front to back, without the invisible ones", () => {
    expect(readMacosInventory(runOnMac(MACOS_INVENTORY, MAC).stdout)).toMatchObject({
      plane: "dip", monitors: undefined, front: "9",
      windows: [{ id: "9", app: "Finder", title: "Reports", bounds: { x: -1440, y: 25, width: 800, height: 500 } }, { id: "8", app: "Notes", title: "" }],
    });
    expect(readMacosInventory(JSON.stringify({ front: 1, windows: [{ id: 1 }] }))).toBeUndefined();
  });

  it("reads the files selected in Finder", () => {
    const { stdout } = runOnMac(MACOS_SELECTION, { ...MAC, finder: ["file:///Users/someone/B%C3%A1o%20c%C3%A1o.pdf", "file:///Users/someone/Sub/", "x-apple:trash"] }, ["4242", "0"]);
    expect(readMacosSelection(stdout, (url: string) => decodeURIComponent(new URL(url).pathname))).toEqual({
      source: { app: "Finder", windowId: "9", windowTitle: "Reports" }, bundle: "finder", files: ["/Users/someone/Báo cáo.pdf"], folders: 1, virtual: 1,
    });
  });

  it("uses the app behind Clark when Clark is already in front", () => {
    const clark = macWindow(5, 4242, "Electron", [0, 0, 100, 100]);
    const { stdout } = runOnMac(MACOS_SELECTION, { ...MAC, front: 4242, windows: [clark, ...MAC.windows], finder: ["file:///a.txt"] }, ["4242", "0"]);
    expect(readMacosSelection(stdout, () => "/a.txt")).toMatchObject({ source: { app: "Finder" }, files: ["/a.txt"] });
  });

  it("knows the system's own key stores by what they are, whatever the Mac's language calls them", async () => {
    // A Mac set to Vietnamese.
    const names = { ...MAC.names, 40: ["Mật khẩu", "com.apple.Passwords"], 41: ["Truy cập chuỗi khóa", "com.apple.keychainaccess"] } as typeof MAC.names;
    const desk = { ...MAC, front: 40, names, windows: [macWindow(20, 40, "Mật khẩu", [0, 0, 500, 400]), macWindow(21, 41, "Truy cập chuỗi khóa", [500, 0, 500, 400]), ...MAC.windows] };
    const system = createDesktopSystem({
      session: { kind: "macos" }, ownPid: 4242, accessibilityTrusted: () => true,
      run: (async (_file: string, [, , , script, ...argv]: string[]) => ({ ok: true, stdout: runOnMac(script!, { ...desk, focused: { AXSelectedText: "hunter2" } }, argv).stdout })) as never,
    });
    expect((await system.inventory() as { windows: { app: string; sensitive: boolean }[] }).windows.map(({ app, sensitive }) => [app, sensitive])).toEqual([
      ["Mật khẩu", true], ["Truy cập chuỗi khóa", true], ["Finder", false], ["Notes", false],
    ]);
    expect(await system.selection()).toEqual({ ok: false, refused: "SENSITIVE_SURFACE" });
  });

  it("asks for selected text only when accessibility was granted, and never for a password", () => {
    const notes = { ...MAC, front: 30, focused: { AXSubrole: "AXTextArea", AXSelectedText: "a few words" } };
    const without = runOnMac(MACOS_SELECTION, notes, ["4242", "0"]);
    expect(without.asked).toEqual([]);
    expect(readMacosSelection(without.stdout, String)).toMatchObject({ source: { app: "Notes" }, text: "" });
    expect(readMacosSelection(runOnMac(MACOS_SELECTION, notes, ["4242", "1"]).stdout, String)).toMatchObject({ text: "a few words" });
    const secret = runOnMac(MACOS_SELECTION, { ...notes, focused: { AXSubrole: "AXSecureTextField", AXSelectedText: "hunter2" } }, ["4242", "1"]).stdout;
    expect(secret).not.toContain("hunter2");
    expect(readMacosSelection(secret, String)).toMatchObject({ secret: true });
  });

  it("reads nothing in an app that is kept out, neither its text nor the files selected in it", async () => {
    const reading = (front: number, excludedApps: string[], names = MAC.names) => {
      const seen: { stdout: string; asked: string[] }[] = [];
      const system = createDesktopSystem({
        session: { kind: "macos" }, ownPid: 4242, accessibilityTrusted: () => true, excludedApps: () => excludedApps,
        run: (async (_file: string, [, , , script, ...argv]: string[]) => {
          const desk = { ...MAC, front, names, finder: ["file:///Users/someone/diary.txt"], focused: { AXSelectedText: "a private line" } };
          seen.push(runOnMac(script!, desk, argv));
          return { ok: true, stdout: seen[0]!.stdout };
        }) as never,
      });
      return { seen, answer: system.selection() };
    };
    for (const [front, excluded] of [[30, ["notes"]], [30, ["Note"]], [20, ["Finder"]]] as const) {
      const { seen, answer } = reading(front, [...excluded]);
      expect(await answer).toEqual({ ok: false, refused: "SENSITIVE_SURFACE" });
      // Neither Finder nor the program that reads other apps' controls was asked for anything.
      expect(seen[0]?.asked).toEqual([]);
      expect(seen[0]?.stdout).not.toMatch(/private|diary/u);
    }
    const passwords = reading(30, [], { ...MAC.names, 30: ["Mật khẩu", "com.apple.Passwords"] });
    expect(await passwords.answer).toEqual({ ok: false, refused: "SENSITIVE_SURFACE" });
    expect(passwords.seen[0]?.asked).toEqual([]);

    const notes = reading(30, ["Diary"]);
    expect(await notes.answer).toMatchObject({ ok: true, text: "a private line" });
  });

  it("tells a permission that was not given from a helper that failed", async () => {
    const failing = (stderr: string) => createDesktopSystem({ session: { kind: "macos" }, ownPid: 1, run: async () => ({ ok: false, reason: "exit", stderr }) });
    expect(await failing("execution error: Error: Not authorized to send Apple events to Finder. (-1743)").selection()).toEqual({ ok: false, refused: "OS_PERMISSION" });
    expect(await failing("execution error: Error: Application isn't running. (-600)").selection()).toEqual({ ok: false, refused: "HELPER_FAILED" });
  });
});

describe("the first look at a Finder selection", () => {
  it("waits while the person answers the question macOS asks, and calls no answer a missing permission", async () => {
    const limits: (number | undefined)[] = [];
    let answer: unknown = { ok: false, reason: "timeout", stderr: "" };
    const system = createDesktopSystem({
      session: { kind: "macos" }, ownPid: 1,
      run: (async (_file: string, _args: string[], options: { timeoutMs?: number }) => {
        limits.push(options.timeoutMs);
        return answer;
      }) as never,
    });
    expect(await system.selection()).toEqual({ ok: false, refused: "OS_PERMISSION" });
    answer = { ok: true, stdout: JSON.stringify({ kind: "finder", front: { app: "Finder", bundle: "com.apple.finder" }, urls: ["file:///tmp/%E1%BA%A3nh%20m%E1%BB%9Bi.png"] }) };
    expect(await system.selection()).toMatchObject({ ok: true, files: ["/tmp/ảnh mới.png"] });
    answer = { ok: false, reason: "timeout", stderr: "" };
    expect(await system.selection()).toEqual({ ok: false, refused: "HELPER_FAILED" });
    expect(limits).toEqual([60_000, 60_000, undefined]);
  });
});

describe("X11", () => {
  const CLARK = 0x100000;
  const EDITOR = 0x200000;
  const OTHER = 0x300000;
  /** The answers of a server with an editor in front of a terminal, and Clark's own window. */
  function server({ active = EDITOR + 1, owner = 0 }: { active?: number; owner?: number }) {
    const apps: Record<number, string> = { [EDITOR + 1]: "Editor", [OTHER + 1]: "XTerm", [CLARK + 1]: "clarkcant", [CLARK + 2]: "" };
    const look = {
      root: 1,
      clientOf: (id: number) => id & ~0xfffff,
      serverOwned: (id: number) => id < 0x100000,
      children: async (id: number) => (id === 1 ? [CLARK + 2, OTHER + 1, CLARK + 1, EDITOR + 1, 5] : []),
      monitors: async () => [{ x: 0, y: 0, width: 800, height: 600 }],
      number: async (id: number, name: string) => (name === "_NET_ACTIVE_WINDOW" && id === 1 ? active : undefined),
      visible: async () => true,
      place: async (id: number) => ({ x: id & 0xff, y: 0, width: 100, height: 100, border: id === OTHER + 1 ? 2 : 0 }),
      property: async (id: number, name: string) => {
        if (name === "WM_CLASS") return { format: 8, value: Buffer.from(`x\0${apps[id]}\0`) };
        if (name === "WM_NAME" && apps[id] !== "") return { format: 8, value: Buffer.from(`window of ${apps[id]}`) };
        return undefined;
      },
      selectionOwner: async () => owner,
    };
    // SAFETY: the questions the inventory asks, answered from the table above.
    return (async (_env: unknown, ask: (x: never) => unknown) => ask(look as never)) as never;
  }
  const x11 = (state: Parameters<typeof server>[0], readPrimaryText = vi.fn(async () => "chosen words"), extra = {}) => ({
    readPrimaryText,
    system: createDesktopSystem({ session: { kind: "x11" }, ownPid: 1, env: {}, ownWindowIds: () => [String(CLARK + 1)], readPrimaryText, x11: server(state), ...extra }),
  });

  it("lists windows from the server's own tree, borders included, and knows Clark's other windows by their connection", async () => {
    const answer = await x11({}).system.inventory();
    expect(answer).toMatchObject({
      ok: true, front: String(EDITOR + 1),
      windows: [
        { app: "Editor", title: "window of Editor", own: false },
        { app: "clarkcant", own: true },
        { app: "XTerm", bounds: { x: 1, width: 100 }, frame: { x: -1, y: -2, width: 104, height: 104 } },
        { app: "x", title: "", own: true },
      ],
    });
  });

  it("reads the selected text of the app the person was in", async () => {
    expect(await x11({ owner: EDITOR + 9 }).system.selection()).toMatchObject({ ok: true, text: "chosen words", source: { app: "Editor", windowTitle: "window of Editor" } });
  });

  it("does not read text selected earlier in another app, or in an app that is kept out", async () => {
    const elsewhere = x11({ owner: OTHER + 9 });
    expect(await elsewhere.system.selection()).toEqual({ ok: false, refused: "NOTHING_SELECTED" });
    expect(elsewhere.readPrimaryText).not.toHaveBeenCalled();
    const excluded = x11({ owner: EDITOR + 9 }, vi.fn(async () => "private"), { excludedApps: () => ["editor"] });
    expect(await excluded.system.selection()).toEqual({ ok: false, refused: "SENSITIVE_SURFACE" });
    expect(excluded.readPrimaryText).not.toHaveBeenCalled();
  });

  it("uses the app behind Clark when Clark is already in front", async () => {
    expect(await x11({ active: CLARK + 1, owner: EDITOR + 9 }).system.selection()).toMatchObject({ ok: true, source: { app: "Editor" } });
  });

  it("says that the server did not answer", async () => {
    const x = createDesktopSystem({ session: { kind: "x11" }, ownPid: 1, env: {}, x11: (async () => Promise.reject(new Error("no display"))) as never });
    expect(await x.inventory()).toEqual({ ok: false, refused: "HELPER_FAILED" });
    expect(await x.selection()).toEqual({ ok: false, refused: "HELPER_FAILED" });
  });
});

describe("what a system can do", () => {
  const states = (host: Parameters<typeof describeCapabilities>[0]) => Object.fromEntries(describeCapabilities(host).map(({ capability, state, reason }) => [capability, `${state}: ${reason}`]));

  it("is said for each capability on its own", () => {
    expect(states({ kind: "windows", known: {} })).toEqual({
      selection: "unknown: not-tried", accessibility: "unknown: not-tried", "window-capture": "unknown: not-tried", "display-capture": "unknown: not-tried", input: "unsupported: no-input-driver",
    });
    expect(states({ kind: "x11", known: { inventory: "ok" } })).toEqual({
      selection: "supported: text-only", accessibility: "unsupported: not-built", "window-capture": "supported: ready", "display-capture": "supported: ready", input: "unsupported: no-input-driver",
    });
    expect(states({ kind: "macos", known: { inventory: "ok", selection: "OS_PERMISSION" }, permissions: { screen: "denied", accessibility: false } })).toEqual({
      selection: "unsupported: os-permission", accessibility: "unsupported: os-permission", "window-capture": "unsupported: os-permission", "display-capture": "unsupported: os-permission", input: "unsupported: no-input-driver",
    });
  });

  it.each(["wayland", "xwayland", "headless"])("is nothing under %s, with that as the reason", (kind) => {
    const report = states({ kind, known: { inventory: "ok" } });
    expect(Object.values(report).every((state) => state.startsWith("unsupported"))).toBe(true);
    expect(report["display-capture"]).toBe(`unsupported: ${kind}`);
  });
});

it("knows a password manager by the start of its name, however it is written", () => {
  for (const app of ["KeePassXC", "1Password 8", "Bitwarden", "Keychain Access", "SecurityAgent", "org.gnome.Seahorse"]) expect(isSensitiveApp(app)).toBe(true);
  for (const app of ["Editor", "", "Notes", "Finder"]) expect(isSensitiveApp(app)).toBe(false);
  expect(isSensitiveApp("My Diary", ["mydiary"])).toBe(true);
  expect(isSensitiveApp("Editor", ["—"])).toBe(false);
  // The same Vietnamese name, typed with whole letters and stored by a file system with separate marks.
  expect(isSensitiveApp("Nhật ký".normalize("NFD"), ["Nhật ký".normalize("NFC")])).toBe(true);
});
