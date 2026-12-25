import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { chromium, type Browser, type FrameLocator, type Page } from "playwright";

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

async function openNote(): Promise<{ page: Page; frame: FrameLocator }> {
  host = await startDevHost({ root: NOTE, port: 0, watchFiles: false });
  browser = await chromium.launch({ headless: true, args: await chromiumTestArgs(chromium) });
  const page = await browser.newPage();
  await page.goto(host.url);
  return { page, frame: page.frameLocator("iframe[data-dev-frame]") };
}

type NoteApi = {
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

const status = (frame: FrameLocator, name: string) => frame.locator(`[data-note-status='${name}']`).waitFor({ timeout: 10_000 });

describe("the note example in Chromium", () => {
  it("keeps a draft while typing, and changes the note only when the person saves", async () => {
    const { page, frame } = await openNote();
    const text = frame.locator("textarea");

    await text.fill("mua sữa");
    await status(frame, "unsaved");
    expect(await held(frame)).toEqual({ draft: "mua sữa" });

    await page.reload();
    await status(frame, "unsaved");
    expect(await text.inputValue()).toBe("mua sữa");

    await frame.locator("[data-note-save]").click();
    await status(frame, "saved");
    expect(await held(frame)).toEqual({ body: "mua sữa", draft: null });

    await text.fill("mua sữa và trứng");
    await status(frame, "unsaved");
    await frame.locator("[data-note-discard]").click();
    await status(frame, "discarded");
    expect(await text.inputValue()).toBe("mua sữa");
    expect(await held(frame)).toEqual({ body: "mua sữa", draft: null });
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
    expect(await held(frame)).toEqual({ body: "bản của tôi", draft: null });
    expect(await frame.locator("[data-note-conflict]").isHidden()).toBe(true);

    await text.fill("gõ thêm");
    await status(frame, "unsaved");
    await writeElsewhere(frame, { body: "lại đổi", draft: null });
    await status(frame, "conflict");
    await frame.locator("[data-note-discard]").click();
    await status(frame, "discarded");
    expect(await text.inputValue()).toBe("lại đổi");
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
    expect(await held(frame)).toEqual({ body: `${long}!`, draft: null });
  }, 60_000);
});
