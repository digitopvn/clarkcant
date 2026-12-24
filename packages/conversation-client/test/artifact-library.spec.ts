import type { ArtifactLibraryKind, ArtifactLibraryResponse, Instant } from "@clarkcant/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GatewayError } from "../src/api.ts";
import { type AppIntentHost, runAppIntent } from "../src/app-intents.ts";
import { ArtifactOpenRefused } from "../src/artifact-library/artifact-library.tsx";
import { LibraryBrowse, type LibraryBrowseProps } from "../src/artifact-library/library-browse.tsx";
import { relativeTime, sizeLabel, tableRows } from "../src/artifact-library/library-format.ts";
import { previewShape } from "../src/artifact-library/library-preview.tsx";
import { draftWithPrompt, type LibraryHost, type LibraryHostDeps, useLibraryHost } from "../src/artifact-library/use-library-host.ts";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS } from "../src/i18n/messages.ts";
import type { LocaleState } from "../src/i18n/use-locale.ts";

/**
 * The library's page: it offers to create only what the node says can be made, counts what there is, and offers no
 * card it cannot open. What it asks of the conversation goes through what the page already does.
 */

const NOW = new Date("2026-12-20T12:00:00.000Z");
const AT = "2026-12-20T11:55:00.000Z" as Instant;
const en: LocaleState = { locale: "en", setLocale: () => undefined, t: (key) => CATALOGS.en[key] };

const kind = (id: string, override: Partial<ArtifactLibraryKind> = {}): ArtifactLibraryKind => ({
  id,
  names: { en: `${id} name`, vi: `${id} tên` },
  icon: "file",
  open: { type: "source" },
  count: 0,
  ...override,
});

const data: ArtifactLibraryResponse = {
  kinds: [
    kind("document", { icon: "document", count: 1 }),
    kind("spreadsheet", { icon: "sheet", count: 1 }),
    kind("mini-app", { icon: "mini-app", create: { prompt: { en: "Make a tool that ", vi: "Tạo công cụ " } } }),
  ],
  items: [
    { itemId: "attachment:att_1", kindId: "document", title: "Plan.md", updatedAt: AT, sizeBytes: 2048, target: { source: "attachment", attachmentId: "att_1", mimeType: "text/markdown", conversationId: "conv_1" } },
    { itemId: "widget:wid_1", kindId: "spreadsheet", title: "Budget", updatedAt: AT, version: 3, target: { source: "widget", conversationId: "conv_2", instanceId: "wid_1" } },
  ],
  total: 2,
  truncated: false,
  problems: [],
};

const noop = (): void => undefined;
const client = { artifactContent: () => Promise.reject(new Error("unused")), attachmentBlob: () => Promise.reject(new Error("unused")) };

function page(override: Partial<LibraryBrowseProps> = {}): string {
  const props: LibraryBrowseProps = {
    client,
    data,
    status: "ready",
    kindId: undefined,
    asked: "",
    opening: undefined,
    now: NOW,
    canShowConversation: () => true,
    onKind: noop,
    onRetry: noop,
    onCreate: noop,
    onOpenItem: noop,
    ...override,
  };
  return renderToStaticMarkup(createElement(LocaleProvider, { value: en, children: createElement(LibraryBrowse, props) }));
}

const buttonOf = (html: string, attribute: string): string => new RegExp(`<button[^>]*${attribute}[^>]*>`).exec(html)?.[0] ?? "";

describe("the library page", () => {
  it("offers a create tile only for a kind that can be made here", () => {
    const html = page();
    expect(html.match(/data-library-create="/g)).toHaveLength(1);
    expect(html).toContain('data-library-create="mini-app"');
  });

  it("counts every kind that has something, and draws no filter for an empty one", () => {
    const html = page();
    expect(html).toContain("All <span>2</span>");
    expect(html).toContain("document name <span>1</span>");
    expect(html).not.toContain('data-library-filter="mini-app"');
  });

  it("says when each thing changed, with its size and version where known", () => {
    const html = page();
    expect(html).toContain("document name · 5 minutes ago · 2 KB");
    expect(html).toContain("spreadsheet name · 5 minutes ago · version 3");
  });

  it("does not offer to open a widget when the person cannot be taken to its conversation", () => {
    const html = page({ canShowConversation: (id) => id === "conv_1" });
    expect(buttonOf(html, 'data-library-item="widget:wid_1"')).toContain("disabled");
    // A file is shown inside the library, so nothing has to be left to see it.
    expect(buttonOf(html, 'data-library-item="attachment:att_1"')).not.toContain("disabled");
    expect(html).toContain(CATALOGS.en["artifacts.blocked"]);
  });

  it("tells an empty library, an empty search, a read under way and a failed one apart", () => {
    const none = { ...data, items: [] };
    expect(page({ data: none })).toContain(CATALOGS.en["artifacts.empty"]);
    const nothingKept = { ...none, total: 0 };
    expect(page({ data: nothingKept })).not.toContain("cc-library-chip");
    expect(page({ data: nothingKept, kindId: "document" })).toContain('data-library-filter="document"');
    expect(page({ data: none, asked: "tax" })).toContain("tax");
    expect(page({ data: none, asked: "tax" })).not.toContain(CATALOGS.en["artifacts.empty"]);
    expect(page({ data: undefined, status: "loading" })).toContain(CATALOGS.en["artifacts.loading"]);
    const failed = page({ data: undefined, status: "failed" });
    expect(failed).toContain('role="alert"');
    expect(failed).toContain(CATALOGS.en["artifacts.retry"]);
    expect(failed).not.toContain("data-library-item");
  });
});

describe("what the library reads and writes", () => {
  it("writes times, sizes and the first rows of a table", () => {
    expect(relativeTime("2026-12-19T12:00:00.000Z", NOW, "en")).toBe("yesterday");
    expect(sizeLabel(512, "en")).toBe("512 B");
    expect(sizeLabel(1536, "en")).toBe("1.5 KB");
    expect(tableRows('name,note\n"A, B","say ""hi"""\nc,d\ne,f', ",", 3, 2)).toEqual([["name", "note"], ["A, B", 'say "hi"'], ["c", "d"]]);
  });

  it("draws no preview for markup a browser could run, or a file too large to read for a card", () => {
    expect(previewShape("image/png", 1000)).toBe("image");
    expect(previewShape("image/svg+xml", 1000)).toBe("none");
    expect(previewShape("text/markdown", 10 * 1024 * 1024)).toBe("none");
    expect(previewShape("text/csv", 100)).toBe("table");
  });
});

describe("what the library asks of the conversation", () => {
  afterEach(() => vi.unstubAllGlobals());

  function host(override: Partial<LibraryHostDeps> = {}) {
    const calls: unknown[][] = [];
    const record = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
    let draft = "keep this";
    const deps: LibraryHostDeps = {
      client: { pin: (...args) => (calls.push(["pin", ...args]), Promise.resolve({ timeline: {} } as never)) },
      conversationId: "conv_1",
      onOpenConversation: record("switch"),
      maySwitch: true,
      openSavedTool: record("tool"),
      applyTimeline: record("timeline"),
      setDraft: (update) => void (draft = update(draft)),
      composerInput: { current: null },
      showComposer: record("composer"),
      t: en.t,
      ...override,
    };
    let made: LibraryHost | undefined;
    const Probe = (): null => {
      made = useLibraryHost(deps);
      return null;
    };
    renderToStaticMarkup(createElement(Probe));
    vi.stubGlobal("window", { setTimeout: noop, requestAnimationFrame: noop });
    return { library: made!, calls, draft: () => draft };
  }

  it("puts a create sentence after what was already typed, and sends nothing", () => {
    const { library, calls, draft } = host();
    library.onCreate({ kindId: "mini-app", prompt: "Make a tool that " });
    expect(draft()).toBe("keep this\nMake a tool that ");
    expect(calls).toEqual([["composer"]]);
    expect(draftWithPrompt("  ", "Make ")).toBe("Make ");
  });

  it("pins a widget from another conversation there, then goes to it", async () => {
    const { library, calls } = host();
    await library.onOpen({ type: "widget", conversationId: "conv_2", instanceId: "wid_1" });
    expect(calls).toEqual([["pin", "conv_2", "wid_1", "expanded"], ["switch", "conv_2"]]);
  });

  it("goes to a widget that is already pinned", async () => {
    const pin = () => Promise.reject(new GatewayError(409, "ALREADY_PINNED", "pinned"));
    const { library, calls } = host({ client: { pin } });
    await library.onOpen({ type: "widget", conversationId: "conv_2", instanceId: "wid_1" });
    expect(calls).toEqual([["switch", "conv_2"]]);
  });

  it("says why it stays when no pin is left", async () => {
    const pin = () => Promise.reject(new GatewayError(409, "PIN_LIMIT_REACHED", "full"));
    const { library, calls } = host({ client: { pin } });
    await expect(library.onOpen({ type: "widget", conversationId: "conv_2", instanceId: "wid_1" })).rejects.toThrow(ArtifactOpenRefused);
    expect(calls).toEqual([]);
  });

  it("offers another conversation only when leaving this one loses nothing", () => {
    expect(host({ maySwitch: false }).library.canShowConversation("conv_2")).toBe(false);
    expect(host({ maySwitch: false }).library.canShowConversation("conv_1")).toBe(true);
    expect(host({ onOpenConversation: undefined }).library.canShowConversation("conv_2")).toBe(false);
  });
});

describe("the app intent that opens the library", () => {
  const decision = { kind: "intent", intent: { kind: "artifacts.open" }, requiresConfirmation: false, readBack: "opening" } as const;

  it("is carried out by the host that has a library", async () => {
    const openArtifacts = vi.fn();
    expect((await runAppIntent(decision, { openArtifacts } as unknown as AppIntentHost)).ran).toBe(true);
    expect(openArtifacts).toHaveBeenCalledOnce();
  });

  it("is refused with a reason where there is none", async () => {
    const run = await runAppIntent(decision, {} as AppIntentHost);
    expect(run.ran).toBe(false);
    expect([CATALOGS.en["artifacts.intent.unavailable"], CATALOGS.vi["artifacts.intent.unavailable"]]).toContain(run.say);
  });
});
