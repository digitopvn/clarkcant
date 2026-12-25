import type { ArtifactLibraryKind, ArtifactLibraryResponse, Instant } from "@clarkcant/contracts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type AppIntentHost, runAppIntent } from "../src/app-intents.ts";
import { ArtifactOpenRefused } from "../src/artifact-library/artifact-library.tsx";
import { carriesCreation, creationSteps } from "../src/artifact-library/creation-progress.ts";
import { LibraryBrowse, type LibraryBrowseProps } from "../src/artifact-library/library-browse.tsx";
import { relativeTime, sizeLabel, tableRows } from "../src/artifact-library/library-format.ts";
import { previewShape } from "../src/artifact-library/library-preview.tsx";
import { findWidgetMessage, type RevealHistory, takePendingReveal } from "../src/artifact-library/reveal-widget.ts";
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

  function host(override: Partial<LibraryHostDeps> = {}, drawn = false) {
    const calls: unknown[][] = [];
    const record = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
    let draft = "keep this";
    const deps: LibraryHostDeps = {
      conversationId: "conv_1",
      onOpenConversation: record("switch"),
      maySwitch: true,
      openSavedTool: record("tool"),
      history: { messages: () => [], hasOlder: () => false, olderFailed: () => false, loadOlder: () => Promise.resolve() },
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
    vi.stubGlobal("window", { setTimeout: noop, requestAnimationFrame: noop, innerHeight: 800 });
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const place = (rooms: number) => ({ getClientRects: () => ({ length: rooms }) });
    // A hidden match stands before the drawn one, as a closed panel's copy would.
    vi.stubGlobal("document", { querySelectorAll: () => (drawn ? [place(0), place(1)] : [place(0)]) });
    return { library: made!, calls, draft: () => draft };
  }

  it("puts a create sentence after what was already typed, and sends nothing", () => {
    const { library, calls, draft } = host();
    library.onCreate({ kindId: "mini-app", prompt: "Make a tool that " });
    expect(draft()).toBe("keep this\nMake a tool that ");
    expect(calls).toEqual([["composer"]]);
    expect(draftWithPrompt("  ", "Make ")).toBe("Make ");
  });

  it("goes to another conversation to show its widget there, pinning nothing", async () => {
    const { library, calls } = host();
    await library.onOpen({ type: "widget", conversationId: "conv_2", instanceId: "wid_1" });
    expect(calls).toEqual([["switch", "conv_2"]]);
    // The page drawn for that conversation is handed the widget to show, once.
    expect(takePendingReveal("conv_1")).toBeUndefined();
    expect(takePendingReveal("conv_2")).toBe("wid_1");
    expect(takePendingReveal("conv_2")).toBeUndefined();
  });

  it("shows a widget already drawn here without reading anything", async () => {
    const unread = { messages: () => [], hasOlder: () => true, olderFailed: () => false, loadOlder: () => Promise.reject(new Error("unused")) };
    const { library, calls } = host({ history: unread }, true);
    await library.onOpen({ type: "widget", conversationId: "conv_1", instanceId: "wid_1" });
    expect(calls).toEqual([]);
  });

  it("says so, and stays, when the history holds no such widget", async () => {
    const { library } = host();
    await expect(library.onOpen({ type: "widget", conversationId: "conv_1", instanceId: "wid_1" })).rejects.toThrow(ArtifactOpenRefused);
  });

  it("offers another conversation only when leaving this one loses nothing", () => {
    expect(host({ maySwitch: false }).library.canShowConversation("conv_2")).toBe(false);
    expect(host({ maySwitch: false }).library.canShowConversation("conv_1")).toBe(true);
    expect(host({ onOpenConversation: undefined }).library.canShowConversation("conv_2")).toBe(false);
  });
});

describe("finding a widget further back", () => {
  const message = (messageId: string, instanceId?: string) =>
    ({ messageId, blocks: instanceId === undefined ? [{ type: "text" }] : [{ type: "surface", snapshot: { instanceId } }] }) as never;
  const rendered = () => Promise.resolve();

  function history(pages: unknown[][], failAt = -1): RevealHistory & { reads: () => number } {
    let held = pages.length - 1;
    let reads = 0;
    let failed = false;
    return {
      messages: () => pages.slice(held).flat() as never,
      hasOlder: () => held > 0,
      olderFailed: () => failed,
      loadOlder: () => {
        reads += 1;
        if (reads === failAt) failed = true;
        else held -= 1;
        return Promise.resolve();
      },
      reads: () => reads,
    };
  }

  it("reads older pages until the message holding it is loaded", async () => {
    const pages = [[message("m1")], [message("m2", "wid_1")], [message("m3")], [message("m4")]];
    const read = history(pages);

    expect(await findWidgetMessage(read, "wid_1", rendered)).toBe("m2");
    expect(read.reads()).toBe(2);
  });

  it("answers from what is loaded, taking the newest message that holds it", async () => {
    const read = history([[message("m1", "wid_1"), message("m2", "wid_1")]]);
    expect(await findWidgetMessage(read, "wid_1", rendered)).toBe("m2");
    expect(read.reads()).toBe(0);
  });

  it("gives up at the start of the history, or when a page cannot be read", async () => {
    expect(await findWidgetMessage(history([[message("m1")], [message("m2")]]), "wid_1", rendered)).toBeUndefined();
    const failing = history([[message("m1", "wid_1")], [message("m2")]], 1);
    expect(await findWidgetMessage(failing, "wid_1", rendered)).toBeUndefined();
    expect(failing.reads()).toBe(1);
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

describe("what is being made", () => {
  it("counts the steps that ended and names the one under way, without a percentage", () => {
    const step = (status: string, label: string) => ({ kind: "tool" as const, block: { status, label } });
    expect(creationSteps([step("done", "Read"), { kind: "text", text: "x" }, step("failed", "Fetch"), step("running", "Write")])).toEqual({ done: 1, step: "Write" });
    expect(creationSteps([])).toEqual({ done: 0, step: undefined });
  });

  it("follows only the send that still carries the create sentence", () => {
    const armed = { kindId: "document", prompt: "Create a document about " };
    expect(carriesCreation(armed, "Create a document about the beta launch")).toBe(true);
    expect(carriesCreation(armed, "notes first\nCreate a document about costs")).toBe(true);
    expect(carriesCreation(armed, "what time is it")).toBe(false);
  });

  it("shows the request, the step and a Cancel while the reply runs, and no card once it ends", () => {
    const html = page({
      data: { ...data, items: [], total: 0 },
      creating: { kindId: "mini-app", request: "Make a tool that splits a bill", done: 2, step: "Saving the tool" },
    });
    expect(html).toContain('data-library-creating="mini-app"');
    expect(html).toContain("Make a tool that splits a bill");
    expect(html).toContain("Saving the tool");
    expect(html).toContain("2 steps done");
    expect(html).toContain('aria-label="Cancel making the mini-app name"');
    expect(html).not.toContain("%");
    expect(page()).not.toContain("data-library-creating");
    // A filter for another kind, and a search, show only what they asked for.
    const other = { kindId: "mini-app", request: "r", done: 0, step: undefined };
    expect(page({ creating: other, kindId: "document" })).not.toContain("data-library-creating");
    expect(page({ creating: other, asked: "plan" })).not.toContain("data-library-creating");
  });
});

describe("ordering and searching inside", () => {
  it("offers the three orders, the newest first chosen", () => {
    const html = page();
    expect(html).toContain('data-library-sort="true"');
    expect(html.match(/<option value="[a-z]+"( selected="")?>[^<]+/g)).toEqual([
      '<option value="recent" selected="">Recently edited',
      '<option value="oldest">Oldest first',
      '<option value="name">Name A–Z',
    ]);
    expect(page({ sort: "name" })).toContain('<option value="name" selected="">');
  });

  it("says when a match is inside, and when not everything could be read", () => {
    const found = { ...data, items: [{ ...data.items[0]!, matched: "content" as const }], contentPartial: true };
    const html = page({ data: found, asked: "costs" });
    expect(html).toContain("Found in the content");
    expect(html).toContain("Some files were too large or too many to read through");
    expect(page()).not.toContain("Found in the content");
  });
});
