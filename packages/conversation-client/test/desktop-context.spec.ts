import { describe, expect, it, vi } from "vitest";

import { DESKTOP_CAPABILITIES, DESKTOP_REFUSALS, regionCaptureRequestSchema, type DesktopCollection } from "@clarkcant/contracts";

import { capabilitiesWithoutBridge, desktopContextClient, wholeDisplay, wholeWindow } from "../src/desktop-context.ts";
import { collectionText, refName, refusalText } from "../src/DesktopContextTray.tsx";
import { CATALOGS, type MessageKey } from "../src/i18n/messages.ts";

/** What the page makes of the desktop shell's answers: read with the contract, and never guessed at. */

const status = {
  version: 1,
  capabilities: DESKTOP_CAPABILITIES.map((capability) => ({ capability, state: "unsupported", reason: "wayland" })),
  grants: { read: true, capture: false, input: false, storage: false, export: false },
  shortcut: { accelerator: "CommandOrControl+Shift+Space", enabled: true, registered: false },
  excludedApps: [],
  capturing: false,
};
const shell = (desktopContext: Record<string, unknown>) => ({ clarkcant: { setCompactMode: () => undefined, desktopContext } });
const answering = (method: string, answer: unknown) => desktopContextClient(shell({ [method]: async () => answer }))!;

describe("a window without the desktop's half", () => {
  it("has none of the five powers, and says whether that is the browser or an old app", () => {
    for (const [scope, reason] of [[{}, "browser-page"], [{ clarkcant: { setCompactMode: () => undefined } }, "older-shell"]] as const) {
      expect(desktopContextClient(scope)).toBeUndefined();
      expect(capabilitiesWithoutBridge(scope)).toEqual(DESKTOP_CAPABILITIES.map((capability) => ({ capability, state: "unsupported", reason })));
    }
  });
});

describe("an answer from the shell", () => {
  it("is taken as it is when the contract knows it", async () => {
    const setGrant = vi.fn(async () => ({ ok: true, status }));
    expect(await desktopContextClient(shell({ setGrant }))!.setGrant("read", true)).toEqual({ ok: true, status });
    expect(setGrant).toHaveBeenCalledExactlyOnceWith("read", true);
    expect(await answering("collectSelection", { ok: false, refused: "GRANT_MISSING", grant: "read" }).collectSelection()).toEqual({ ok: false, refused: "GRANT_MISSING", grant: "read" });
  });

  it.each([
    ["nothing", undefined],
    ["a status with a power missing", { ok: true, status: { ...status, capabilities: status.capabilities.slice(1) } }],
    ["a status with a grant this version does not know", { ok: true, status: { ...status, grants: { ...status.grants, everything: true } } }],
    ["a refusal in words of its own", { ok: false, refused: "no window is available" }],
  ])("is not guessed at when it is %s", async (_name, answer) => {
    expect(await answering("status", answer).status("en")).toEqual({ ok: false, refused: "NO_ANSWER" });
  });

  it("is missing when the call fails or the shell does not have it", async () => {
    const failing = desktopContextClient(shell({ pickFiles: () => Promise.reject(new Error("closed")) }))!;
    expect(await failing.pickFiles()).toEqual({ ok: false, refused: "NO_ANSWER" });
    expect(await failing.pickRegion()).toEqual({ ok: false, refused: "NO_ANSWER" });
  });

  it("holding a path instead of a handle is refused whole", async () => {
    const item = {
      version: 1, clientId: "c", handle: `dc_${"a".repeat(32)}`, kind: "file", label: "report.pdf", source: { via: "picker" }, sizeBytes: 3,
      revision: "r", observedAt: "2026-01-02T03:04:05.000Z", ttlMs: 1_000, sensitivity: "confidential", allowedOperations: [],
    };
    const collection = (over: object) => ({ ok: true, collection: { items: [{ ...item, ...over }], skipped: [], incomplete: false } });
    expect(await answering("items", collection({})).items()).toMatchObject({ ok: true });
    expect(await answering("items", collection({ label: "/home/a/report.pdf" })).items()).toEqual({ ok: false, refused: "NO_ANSWER" });
    expect(await answering("items", collection({ path: "/home/a/report.pdf" })).items()).toEqual({ ok: false, refused: "NO_ANSWER" });
  });

  it("becomes a file with exactly the bytes and name it came with", async () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, value) => value);
    const answer = await answering("attach", { ok: true, file: { name: "all.bin", mimeType: "application/octet-stream", contentBase64: Buffer.from(bytes).toString("base64") } }).attach("h");
    if (!answer.ok) throw new Error(answer.refused);
    expect([answer.file.name, answer.file.type]).toEqual(["all.bin", "application/octet-stream"]);
    expect(new Uint8Array(await answer.file.arrayBuffer())).toEqual(bytes);
  });

  it("is shown as a picture only when it is one", async () => {
    const preview = (mimeType: string, contentBase64 = "AAAA") => answering("preview", { ok: true, preview: { kind: "image", mimeType, contentBase64 } }).preview("h");
    expect(await preview("image/png")).toEqual({ ok: true, preview: { kind: "image", url: "data:image/png;base64,AAAA" } });
    for (const answer of [preview("text/html"), preview("image/png,<b>"), preview("image/png", '"><script>')]) expect(await answer).toEqual({ ok: false, refused: "NO_ANSWER" });
  });

  it("pushed after a change is dropped when it cannot be read, and unsubscribed from", () => {
    let push: ((payload: unknown) => void) | undefined;
    const stop = vi.fn();
    const heard = vi.fn();
    const off = desktopContextClient(shell({ onChanged: (callback: typeof push) => ((push = callback), stop) }))!.onChanged(heard);
    push?.({ ...status, version: 2 });
    expect(heard).not.toHaveBeenCalled();
    push?.(status);
    expect(heard).toHaveBeenCalledExactlyOnceWith(status);
    off();
    expect(stop).toHaveBeenCalledOnce();
  });
});

it("a whole window or screen is asked for in its own named space, with the placement it was listed with", () => {
  const display = { displayId: "2", bounds: { x: -1920, y: -200, width: 1920, height: 1080 }, scaleFactor: 1.5, rotation: 90 as const, geometryRevision: "d" };
  const window = { windowId: "7", app: "Editor", title: "notes", displayId: "2", size: { width: 300.5, height: 200 }, scaleFactor: 1.5, geometryRevision: "w" };
  for (const request of [wholeDisplay(display), wholeWindow(window)]) expect(regionCaptureRequestSchema.safeParse(request).success).toBe(true);
  expect(wholeDisplay(display)).toMatchObject({ space: { kind: "display", displayId: "2" }, scale: 1.5, rect: { x: 0, y: 0, width: 1920, height: 1080 }, geometryRevision: "d" });
  expect(wholeWindow(window)).toMatchObject({ space: { kind: "window", windowId: "7" }, scale: 1.5, rect: { x: 0, y: 0, width: 300.5, height: 200 }, geometryRevision: "w" });
});

describe.each(["vi", "en"] as const)("the words in %s", (locale) => {
  const t = (key: MessageKey): string => CATALOGS[locale][key];

  it("say something for every refusal, with no blank left in it", () => {
    const said = [...DESKTOP_REFUSALS, "NO_ANSWER" as const].map((refused) => refusalText(t, { ok: false, refused, ...(refused === "GRANT_MISSING" ? { grant: "capture" as const } : {}) }));
    for (const words of said) expect(words).toMatch(/^[^{}]{20,}$/u);
    expect(new Set(said).size).toBe(said.length);
  });

  it("name what was left out and never claim that nothing came as a success", () => {
    const collection = (over: Partial<DesktopCollection>) => collectionText(t, { items: [], skipped: [], incomplete: false, ...over });
    const left = collection({ skipped: [{ reason: "sensitive", count: 2 }], incomplete: true });
    expect(left).toContain("2");
    expect(left).toContain(t("desk.incomplete"));
    expect(left).not.toContain(t("desk.brought").split("{")[0]);
  });

  it("call a picture and a piece of text what they are, and a file by its name", () => {
    const named = (ref: object) => refName(t, { label: "report.pdf", ...ref } as never);
    expect(named({ kind: "file" })).toBe("report.pdf");
    expect(named({ kind: "text" })).toBe(t("desk.kind.text"));
    expect(named({ kind: "region", region: { width: 30, height: 40 } })).toMatch(/30 × 40/);
  });
});
