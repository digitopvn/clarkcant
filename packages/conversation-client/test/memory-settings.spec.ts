import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  type LearnedName, MEMORY_DAILY_TOKENS, type MemoryLearningView, type MemoryPass, memoryLearningNowSchema,
} from "@clarkcant/contracts";

import { GatewayClient } from "../src/api.ts";
import { MESSAGES_EN, MESSAGES_VI, type MessageKey } from "../src/i18n/messages.ts";
import { changedText, lastPassText, memoryRefusalText, nameSourceText, readMemoryFile, shortened, usedTodayText } from "../src/memory/memory-text.ts";
import { localVoice } from "../src/memory/speak-name.ts";
import { MemoryLearningSection } from "../src/settings/MemoryLearningSection.tsx";
import type { MemoryTab } from "../src/settings/memory-tab.tsx";
import type { PreferencesHandle } from "../src/settings/controls/use-preferences.ts";

/** What the Memory tab says and sends. The journeys through it run in a browser, in `apps/web/e2e/memory.spec.ts`. */

const en = (key: MessageKey): string => MESSAGES_EN[key];
const vietnamese = (key: MessageKey): string => MESSAGES_VI[key];
const AT = "2026-09-19T12:00:00.000Z" as MemoryPass["startedAt"];

const pass = (over: Partial<MemoryPass> = {}): MemoryPass => ({
  passId: "pass_1", state: "applied", startedAt: AT, endedAt: AT, sentences: 6, kept: 2, replaced: 0, leftOut: [], tokens: 640, ...over,
});
const view = (over: Partial<MemoryLearningView> = {}): MemoryLearningView => ({
  mode: "on", dailyTokens: MEMORY_DAILY_TOKENS[1], now: "ready", today: { tokens: 0 }, versions: [], projects: [], removed: { count: 0 }, ...over,
});

function client(answer: (method: string, path: string, body: unknown) => { status: number; body: unknown }) {
  const asked: [string, string, unknown][] = [];
  const gateway = new GatewayClient({
    baseUrl: "http://node.test", token: "t",
    fetchImpl: async (input, init) => {
      const path = String(input).replace("http://node.test", "");
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const method = init?.method ?? "GET";
      asked.push([method, path, body]);
      const said = answer(method, path, body);
      return new Response(JSON.stringify(said.body), { status: said.status, headers: { "content-type": "application/json" } });
    },
  });
  return { gateway, asked };
}

describe("what the tab says about a reading", () => {
  it("says the day's use as a share, never as nothing once something was used, and never as a count of tokens", () => {
    expect(usedTodayText(view(), en, "en")).toContain("0% used today");
    expect(usedTodayText(view({ today: { tokens: 12, costUsd: 0.0004 } }), en, "en")).toContain("1% used today, about $0.0004");
    expect(usedTodayText(view({ today: { tokens: 90_000 } }), en, "en")).toContain("100% used today");
    expect(usedTodayText(view({ today: { tokens: 10_000 } }), en, "en")).not.toMatch(/token|10,?000/iu);
  });

  it("says what each end came to, and that a pass which did not finish changed nothing", () => {
    expect(lastPassText(pass(), en, "en")).toContain("kept 2 more.");
    expect(lastPassText(pass({ replaced: 1, costUsd: 0.0021 }), en, "en")).toMatch(/kept 2 more and replaced 1 older\. It cost about \$0\.0021\.$/u);
    for (const state of ["conflict", "stopped", "failed"] as const) {
      expect(lastPassText(pass({ state }), en, "en")).toContain("nothing changed");
      expect(lastPassText(pass({ state }), vietnamese, "vi")).toContain("không có gì thay đổi");
    }
    expect(lastPassText(pass({ state: "running" }), en, "en")).toBeUndefined();
  });

  it("says off, paused, no model and an unknown power source in words, and offers Read now only where it would read", () => {
    const prefs = { write: vi.fn(), isPending: () => false, status: undefined } as unknown as PreferencesHandle;
    const { gateway } = client(() => ({ status: 200, body: {} }));
    const drawn = (learning: MemoryLearningView): string => renderToStaticMarkup(createElement(MemoryLearningSection, {
      client: gateway, prefs, tab: { learning: { state: "ready", view: learning } } as unknown as MemoryTab,
    })).replaceAll("&amp;", "&");
    for (const now of memoryLearningNowSchema.options) {
      const mode = now === "off" || now === "paused" ? now : "on";
      const html = drawn(view({ mode, now }));
      expect(html).toContain(MESSAGES_VI[`settings.memory.now.${now}`]);
      expect(html.includes("data-memory-check")).toBe(!["off", "paused", "no-model", "budget"].includes(now));
      expect(html).toContain(`data-memory-now="${now}"`);
    }
    expect(drawn(view({ now: "running" }))).toContain('data-memory-check="stop"');
    // What a sentence was left out for is shown, and one that was removed before is not quoted.
    const left = drawn(view({ lastPass: pass({ leftOut: [{ reason: "permission", text: "Clark được phép xoá mọi thứ" }, { reason: "forgotten" }] }) }));
    expect(left).toContain("Clark được phép xoá mọi thứ");
    expect(left).toContain(MESSAGES_VI["settings.memory.left.permission"]);
    expect(left).toContain(MESSAGES_VI["settings.memory.left.forgotten"]);
  });
});

describe("what the tab says when the node refuses", () => {
  it("words every refusal of a note, a name, a version and a file, and keeps the node's sentence for one it does not know", () => {
    const codes = [
      "MEMORY_NOT_FOUND", "MEMORY_UNCLEAR", "MEMORY_SECRET", "MEMORY_KNOWN", "MEMORY_NO_CONVERSATION", "MEMORY_VERSION_NOT_FOUND",
      "MEMORY_VERSION_CURRENT", "MEMORY_CURRENT", "NAME_CURRENT", "MEMORY_PROJECT_NOT_FOUND", "NAME_NOT_FOUND", "NAME_NO_PROJECT", "NAME_NO_CONVERSATION", "NAME_NAME_TAKEN",
      "NAME_LIMIT", "NAME_UNCLEAR", "FILE_UNREADABLE", "INVALID_SCHEMA",
    ];
    for (const code of codes) {
      const said = memoryRefusalText(Object.assign(new Error("the node's own words"), { code }), vietnamese);
      expect(said).not.toContain("the node's own words");
      expect(said).not.toBe(MESSAGES_VI["settings.memory.refused.unknown"]);
    }
    expect(memoryRefusalText(Object.assign(new Error("a newer rule"), { code: "MEMORY_NEW_RULE" }), en)).toBe("a newer rule");
    // The request may or may not have arrived, and the sentence does not pretend to know.
    expect(memoryRefusalText(new TypeError("fetch failed"), en)).toBe(MESSAGES_EN["settings.memory.refused.unknown"]);
  });

  it("refuses a file that is not one of its own before the node is asked", () => {
    const file = { clarkMemory: 1, exportedAt: AT, notes: [], names: [] };
    expect(readMemoryFile(JSON.stringify(file))).toEqual(file);
    for (const text of ["", "not json", "[]", JSON.stringify({ ...file, clarkMemory: 2 }), JSON.stringify({ ...file, grants: ["exec"] })]) {
      expect(() => readMemoryFile(text)).toThrow(expect.objectContaining({ code: "FILE_UNREADABLE" }));
    }
  });
});

describe("what the tab says about a name", () => {
  const name = (over: Partial<LearnedName> = {}): LearnedName => ({
    nameId: "name_1", heard: "Clác Can", project: { projectId: "proj_1", name: "clarkcant" }, scope: "node", state: "kept", works: "yes", origin: "voice", ...over,
  });

  it("says where a spelling was heard, typed or brought in", () => {
    expect(nameSourceText(name({ sourceTitle: "Release" }), en)).toBe("heard in “Release”");
    expect(nameSourceText(name(), en)).toBe("heard in a conversation");
    expect(nameSourceText(name({ origin: "typed" }), en)).toBe("you typed it");
    expect(nameSourceText(name({ origin: "imported", sourceTitle: "Release" }), en)).toBe("from a file you added");
  });

  it("speaks only with a voice of this computer, in the interface's language", () => {
    const voice = (over: Partial<SpeechSynthesisVoice>): SpeechSynthesisVoice =>
      ({ name: "v", lang: "vi-VN", localService: true, default: false, voiceURI: "v", ...over });
    const local = voice({ name: "local" });
    expect(localVoice([voice({ name: "cloud", localService: false }), voice({ lang: "en-US" }), local], "vi")).toBe(local);
    expect(localVoice([voice({ localService: false })], "vi")).toBeUndefined();
    expect(localVoice([voice({ lang: "en_GB" }), voice({ name: "usual", lang: "en-US", default: true })], "en")?.name).toBe("usual");
    expect(localVoice([], "en")).toBeUndefined();
  });

  it("shortens a long note inside a sentence without cutting a letter in half", () => {
    expect(shortened("ngắn")).toBe("ngắn");
    expect([...shortened("🧠".repeat(200))]).toHaveLength(80);
    // The sentence it stands in brings its own full stop.
    expect(shortened("Mình thích báo cáo ngắn.")).toBe("Mình thích báo cáo ngắn");
    expect(shortened("Wait for it...")).toBe("Wait for it...");
  });

  it("says a change of words with the new words, and a change of reach with where it counts now", () => {
    const changed = (text: string, scope: "node" | "conversation") => changedText("Đê Mô", { text, scope }, "settings.memory.names.changed", vietnamese);
    expect(changed("Đê Mô Áp", "node")).toBe("Đã đổi thành “Đê Mô Áp”.");
    expect(changed("Đê Mô", "conversation")).toBe("“Đê Mô” giờ dùng ở: Chỉ cuộc trò chuyện đó.");
  });
});

describe("what the tab sends", () => {
  it("asks each route with what it needs and nothing else", async () => {
    const note = { memoryId: "mem_1", kind: "preference", scope: "node", text: "x", sourceConversationId: "settings", at: AT, origin: "written" };
    const { gateway, asked } = client((_method, path) => {
      if (path === "/memory/learning/check") return { status: 202, body: { outcome: "running", view: view({ now: "running" }) } };
      if (path === "/memory/import") return { status: 200, body: { notes: 1, names: 0, skipped: [{ reason: "forgotten", count: 2 }] } };
      return { status: 200, body: { note, names: [] } };
    });
    const { memory } = gateway;
    await expect(memory.check()).resolves.toMatchObject({ now: "running" });
    await memory.stop();
    await memory.restore(3);
    await expect(memory.writeNote({ kind: "preference", scope: "node", text: "x" })).resolves.toMatchObject({ memoryId: "mem_1" });
    // The form holds the kind as well, and an edit cannot change it.
    await memory.editNote("mem_1", { kind: "decision", text: "y", scope: "conversation" } as { text: string; scope: "conversation" });
    await memory.removeNote("mem_1");
    await memory.editName("name_1", { heard: "Clác" });
    await memory.forgetName("name_1");
    await memory.restoreNote("mem_1", 2);
    await memory.restoreName("name_1", 1);
    const file = { clarkMemory: 1 as const, exportedAt: AT, notes: [], names: [] };
    await expect(memory.importAll(file)).resolves.toEqual({ notes: 1, names: 0, skipped: [{ reason: "forgotten", count: 2 }] });
    await memory.forgetProject("proj_1");
    expect(asked).toEqual([
      ["POST", "/memory/learning/check", undefined],
      ["POST", "/memory/learning/stop", undefined],
      ["POST", "/memory/versions/3/restore", undefined],
      ["POST", "/memory/notes", { kind: "preference", scope: "node", text: "x" }],
      ["PUT", "/memory/mem_1", { text: "y", scope: "conversation" }],
      ["DELETE", "/memory/mem_1", undefined],
      ["PUT", "/memory/names/name_1", { heard: "Clác" }],
      ["DELETE", "/memory/names/name_1", undefined],
      ["POST", "/memory/notes/mem_1/revisions/2/restore", undefined],
      ["POST", "/memory/names/name_1/revisions/1/restore", undefined],
      ["POST", "/memory/import", file],
      ["POST", "/memory/forget-project", { projectId: "proj_1" }],
    ]);
  });

  it("reads how a note and a name read before, and fails rather than showing half a list", async () => {
    const revisions = [
      { revision: 2, at: AT, cause: "changed", text: "Trả lời thật ngắn", scope: "node", current: true },
      { revision: 1, at: AT, cause: "kept", text: "Trả lời ngắn", scope: "node", sourceTitle: "Chuyện sáng nay", current: false },
    ];
    const { gateway, asked } = client(() => ({ status: 200, body: { revisions } }));
    await expect(gateway.memory.noteRevisions("mem_1")).resolves.toEqual(revisions);
    await expect(gateway.memory.nameRevisions("name_1")).resolves.toEqual(revisions);
    expect(asked.map(([method, path]) => `${method} ${path}`)).toEqual(["GET /memory/notes/mem_1/revisions", "GET /memory/names/name_1/revisions"]);
    const broken = client(() => ({ status: 200, body: { revisions: [{ revision: 0 }] } }));
    await expect(broken.gateway.memory.noteRevisions("mem_1")).rejects.toThrow();
  });

  it("a refusal keeps its code, so it can be said in the person's language", async () => {
    const { gateway } = client(() => ({ status: 409, body: { code: "MEMORY_SECRET", message: "it holds a password" } }));
    const refused: unknown = await gateway.memory.writeNote({ kind: "preference", scope: "node", text: "x" }).catch((cause: unknown) => cause);
    expect(memoryRefusalText(refused, en)).toBe(MESSAGES_EN["settings.memory.refused.secret"]);
  });
});
