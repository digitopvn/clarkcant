import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { chromium, type Browser, type FrameLocator, type Page } from "playwright";

import { compileAppearance } from "@clarkcant/design-tokens";
import { chromiumTestArgs } from "../../../tools/chromium-test-args.ts";
import { startDevHost, type DevHost } from "../src/dev-host.ts";

/**
 * The note example's frame over the real bridge: typing keeps a draft, only Save changes the note, and a note saved
 * elsewhere is shown rather than overwritten. The dev host answers state writes with a node's revision, schema and size
 * rules.
 */

const NOTE = join(import.meta.dirname, "../../../examples/note-widget");

let host: DevHost | undefined;
let browser: Browser | undefined;

afterEach(async () => {
  await browser?.close();
  browser = undefined;
  await host?.close();
  host = undefined;
});

async function openFrame(): Promise<{ page: Page; frame: FrameLocator }> {
  host = await startDevHost({ root: NOTE, port: 0, watchFiles: false });
  browser = await chromium.launch({ headless: true, args: await chromiumTestArgs(chromium) });
  const page = await browser.newPage();
  await page.goto(host.url);
  return { page, frame: page.frameLocator("iframe[data-dev-frame]") };
}

/** Opened and audited, so nothing the dev host does on its own happens in the middle of what follows. */
async function openNote(): Promise<{ page: Page; frame: FrameLocator }> {
  const opened = await openFrame();
  await opened.page.locator("[data-dev-findings] li").first().waitFor();
  return opened;
}

type NoteApi = {
  appearance: { current: () => { revision: string } | undefined };
  state: { get: () => Record<string, unknown>; revision: () => number; update: (revision: number, patch: Record<string, unknown>) => Promise<void> };
};

/** What the node holds, as the frame's own runtime was last told. */
const held = (frame: FrameLocator): Promise<Record<string, unknown>> =>
  frame.locator("body").evaluate(() => (window as unknown as { clarkcantWidget: { api: () => NoteApi } }).clarkcantWidget.api().state.get());

/** A write that did not come from this view's typing, as another surface's would arrive. */
const writeElsewhere = (frame: FrameLocator, patch: Record<string, unknown>): Promise<void> =>
  frame.locator("body").evaluate(async (_body, change) => {
    const { state } = (window as unknown as { clarkcantWidget: { api: () => NoteApi } }).clarkcantWidget.api();
    await state.update(state.revision(), change);
  }, patch);

/** A write the running frame is not told of, as another surface's reaches a node: its own next write is refused. */
async function writeAtNode(patch: Record<string, unknown>): Promise<void> {
  const url = host?.url;
  const shell = (await (await fetch(new URL("/dev/api/state", url))).json()) as { bridgeNonce: string; widgetState: { revision: number } };
  const answer = await fetch(new URL("/dev/api/widget-state", url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "state.update", nonce: shell.bridgeNonce, expectedRevision: shell.widgetState.revision, patch }),
  });
  expect(await answer.json()).not.toHaveProperty("refused");
}

const status = (frame: FrameLocator, name: string) => frame.locator(`[data-note-status='${name}']`).waitFor({ timeout: 10_000 });

describe("the note example in Chromium", () => {
  it("previews appearance in the isolated frame and follows system changes without restarting the widget", async () => {
    const { page, frame } = await openNote();
    const revision = () => frame.locator("body").evaluate(() =>
      (window as unknown as { clarkcantWidget: { api: () => NoteApi } }).clarkcantWidget.api().appearance.current()?.revision);
    await page.emulateMedia({ colorScheme: "light", reducedMotion: "no-preference" });
    await expect.poll(revision).toBe(compileAppearance({ scheme: "light" }).revision);
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await expect.poll(revision).toBe(compileAppearance({ scheme: "dark", reducedMotion: true }).revision);
    const change = async (selector: string) => {
      await Promise.all([page.waitForEvent("load"), page.locator(selector).click()]);
      await page.locator("[data-dev-findings] li").first().waitFor();
    };
    await change('[data-dev-action="theme"][data-dev-value="light"]');
    await expect.poll(revision).toBe(compileAppearance({ scheme: "light", reducedMotion: true }).revision);
    await change('[data-dev-action="reduced-motion"]');
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "no-preference" });
    await expect.poll(revision).toBe(compileAppearance({ scheme: "light", reducedMotion: true }).revision);
  }, 60_000);

  it("keeps every keystroke typed as soon as the widget is drawn", async () => {
    const { page, frame } = await openFrame();
    const text = frame.locator("textarea");

    await text.click();
    // Long enough to run past the moment the dev host would audit the frame on its own.
    await page.keyboard.type("mua sua va trung cho ca tuan", { delay: 40 });

    expect(await text.inputValue()).toBe("mua sua va trung cho ca tuan");
  }, 60_000);

  it("keeps a draft while typing, and changes the note only when the person saves", async () => {
    const { page, frame } = await openNote();
    const text = frame.locator("textarea");

    await text.fill("mua sữa");
    await status(frame, "unsaved");
    expect(await held(frame)).toEqual({ draft: "mua sữa", draftBase: expect.any(String) });

    await page.reload();
    await status(frame, "unsaved");
    expect(await text.inputValue()).toBe("mua sữa");

    await frame.locator("[data-note-save]").click();
    await status(frame, "saved");
    expect(await held(frame)).toEqual({ body: "mua sữa", draft: null, draftBase: null });

    await text.fill("mua sữa và trứng");
    await status(frame, "unsaved");
    await frame.locator("[data-note-discard]").click();
    await status(frame, "discarded");
    expect(await text.inputValue()).toBe("mua sữa");
    expect(await held(frame)).toEqual({ body: "mua sữa", draft: null, draftBase: null });
  }, 60_000);

  it("shows a note saved elsewhere and keeps what was typed, until the person chooses", async () => {
    const { frame } = await openNote();
    const text = frame.locator("textarea");

    await text.fill("bản của tôi");
    await status(frame, "unsaved");
    await writeElsewhere(frame, { body: "bản ở nơi khác", draft: null });
    await status(frame, "conflict");
    expect(await text.inputValue()).toBe("bản của tôi");
    expect(await frame.locator("[data-note-conflict]").innerText()).toContain("bản ở nơi khác");

    await frame.locator("[data-note-save]").click();
    await status(frame, "saved");
    expect(await held(frame)).toEqual({ body: "bản của tôi", draft: null, draftBase: null });
    expect(await frame.locator("[data-note-conflict]").isHidden()).toBe(true);

    await text.fill("gõ thêm");
    await status(frame, "unsaved");
    await writeElsewhere(frame, { body: "lại đổi", draft: null });
    await status(frame, "conflict");
    await frame.locator("[data-note-discard]").click();
    await status(frame, "discarded");
    expect(await text.inputValue()).toBe("lại đổi");
  }, 60_000);

  it("keeps a restored draft on screen when the note is saved elsewhere after a reload", async () => {
    const { page, frame } = await openNote();
    const text = frame.locator("textarea");

    await text.fill("bản của tôi");
    await status(frame, "unsaved");
    await page.reload();
    await status(frame, "unsaved");
    // Another surface saves its own text and drops the draft with it.
    await writeElsewhere(frame, { body: "bản ở nơi khác", draft: null });
    await status(frame, "conflict");
    expect(await text.inputValue()).toBe("bản của tôi");
    expect(await frame.locator("[data-note-conflict]").innerText()).toContain("bản ở nơi khác");

    // The text on screen is the draft again, so it is there after another reload, still beside the newer note.
    await expect.poll(async () => (await held(frame)).draft).toBe("bản của tôi");
    await page.reload();
    await status(frame, "conflict");
    expect(await text.inputValue()).toBe("bản của tôi");
    expect(await frame.locator("[data-note-conflict]").innerText()).toContain("bản ở nơi khác");
  }, 60_000);

  it("shows a note changed elsewhere after a reload before Save can replace it, however many reloads follow", async () => {
    const { page, frame } = await openNote();
    const text = frame.locator("textarea");

    await text.fill("bản của tôi");
    await status(frame, "unsaved");
    await page.reload();
    await status(frame, "unsaved");
    await writeElsewhere(frame, { body: "bản ở nơi khác" });
    await status(frame, "conflict");
    expect(await text.inputValue()).toBe("bản của tôi");

    await page.reload();
    await status(frame, "conflict");
    expect(await text.inputValue()).toBe("bản của tôi");
    expect(await frame.locator("[data-note-conflict]").innerText()).toContain("bản ở nơi khác");
  }, 60_000);

  it("keeps the text when the page is reloaded right after typing", async () => {
    const { page, frame } = await openNote();
    const text = frame.locator("textarea");

    await text.pressSequentially("mua sữa và trứng", { delay: 40 });
    await page.reload();
    await status(frame, "unsaved");
    expect(await text.inputValue()).toBe("mua sữa và trứng");
  }, 60_000);

  it("does not overwrite a note it was never told had changed", async () => {
    const { frame } = await openNote();
    const text = frame.locator("textarea");

    await text.fill("bản của tôi");
    await status(frame, "unsaved");
    await writeAtNode({ body: "bản ở nơi khác", draft: null });
    await frame.locator("[data-note-save]").click();
    await status(frame, "conflict");
    expect(await text.inputValue()).toBe("bản của tôi");
    expect(await frame.locator("[data-note-conflict]").innerText()).toContain("bản ở nơi khác");
    await expect.poll(async () => (await held(frame)).draft).toBe("bản của tôi");
    expect((await held(frame)).body).toBe("bản ở nơi khác");

    await frame.locator("[data-note-save]").click();
    await status(frame, "saved");
    expect(await held(frame)).toEqual({ body: "bản của tôi", draft: null, draftBase: null });
  }, 60_000);

  it("replaces only a note that was on screen when Save was pressed", async () => {
    const { frame } = await openNote();
    const text = frame.locator("textarea");

    await text.fill("bản của tôi");
    await status(frame, "unsaved");
    await writeAtNode({ body: "bản ở nơi khác", draft: null });
    // Typed and pressed in one turn, so the draft is kept only as Save takes the focus, and that write is refused.
    await text.evaluate((area: HTMLTextAreaElement) => {
      const save = document.querySelector<HTMLButtonElement>("[data-note-save]");
      area.focus();
      area.value = "bản của tôi, thêm";
      area.dispatchEvent(new Event("input"));
      save?.dispatchEvent(new PointerEvent("pointerdown"));
      save?.focus();
      save?.click();
    });
    await status(frame, "conflict");
    await expect.poll(async () => (await held(frame)).draft).toBe("bản của tôi, thêm");
    expect((await held(frame)).body).toBe("bản ở nơi khác");
    expect(await text.inputValue()).toBe("bản của tôi, thêm");
  }, 60_000);

  it("keeps the draft at once when the focus leaves the text", async () => {
    const { frame } = await openNote();

    // Typed and left in one turn, so no pause can have passed.
    const kept = await frame.locator("textarea").evaluate((text: HTMLTextAreaElement) => {
      text.focus();
      text.value = "mua sữa";
      text.dispatchEvent(new Event("input"));
      text.blur();
      return Promise.resolve().then(
        () => (window as unknown as { clarkcantWidget: { api: () => NoteApi } }).clarkcantWidget.api().state.get().draft,
      );
    });
    expect(kept).toBe("mua sữa");
  }, 60_000);

  it("keeps a draft while the person types without pausing, and not once for every key", async () => {
    const { frame } = await openNote();
    const text = frame.locator("textarea");

    let typing = true;
    const typed = text.pressSequentially("a".repeat(48), { delay: 150 }).then(() => {
      typing = false;
    });
    await expect.poll(async () => typeof (await held(frame)).draft, { timeout: 6_000 }).toBe("string");
    expect(typing).toBe(true);
    await typed;
    await status(frame, "unsaved");
    await expect.poll(async () => (await held(frame)).draft).toBe("a".repeat(48));
    // A host takes only so many messages from a frame, so writes are paced rather than sent for every key.
    const writes = await frame.locator("body").evaluate(() => (window as unknown as { clarkcantWidget: { api: () => NoteApi } }).clarkcantWidget.api().state.revision());
    expect(writes).toBeLessThanOrEqual(12);
  }, 60_000);

  it("says when a note is too long to keep a draft beside it, and Save still keeps it", async () => {
    const { frame } = await openNote();
    const text = frame.locator("textarea");
    // Three bytes a character: the saved text fits the state limit, and a second copy as a draft does not.
    const long = "ậ".repeat(3_000);

    await text.fill(long);
    await status(frame, "unsaved");
    await frame.locator("[data-note-save]").click();
    await status(frame, "saved");
    await text.fill(`${long}!`);
    await status(frame, "tooLarge");
    await frame.locator("[data-note-save]").click();
    await status(frame, "saved");
    expect(await held(frame)).toEqual({ body: `${long}!`, draft: null, draftBase: null });
  }, 60_000);
});
