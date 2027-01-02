import { expect, type Locator, type Page } from "@playwright/test";
import { DEFAULT_EXECUTION_POLICY_CONFIG } from "@clarkcant/contracts";

import { box, composer, middle, send, test, type Bench } from "./canvas-bench.ts";
import { STAGE_RUN } from "./layout-journeys.ts";
import { holdNodeEvents } from "./node-events-hold.ts";

/**
 * A host button that would refuse a press says so, and one that replaces somebody's words takes only a deliberate one.
 *
 * Every press here is a real pointer or touch press on the real page.
 */

/** From one tap to the next: well inside the second of quiet a held button asks for, on a slow machine too. */
const STEADY_MS = 450;
/** Longer than a widget's ground is remembered. */
const TAPPING_MS = 12_000;
/** Past the second of quiet. */
const A_PAUSE_MS = 1_500;

async function openApp({ page, node }: Bench): Promise<void> {
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await composer(page).waitFor();
}

/** A widget is put on the canvas and the canvas closed again, so a frame has just been over the conversation. */
async function visitCanvasWidget(page: Page): Promise<void> {
  await page.locator("[data-put-on-canvas^='widget:']").last().click();
  // A phone lists what is on the canvas; the widget runs once its row is opened.
  await page.locator("[data-phone-thing] .cc-phone-row-head").tap();
  await expect(page.locator("[data-phone-thing] [data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  // Long enough for the host to have looked at where the frame stands.
  await page.waitForTimeout(500);
  await page.locator("[data-phone-close]").tap();
  await expect(page.locator("[data-phone-thing]")).toHaveCount(0);
}

const opacity = (button: Locator): Promise<number> => button.evaluate((element) => Number(getComputedStyle(element).opacity));

test.describe("on a phone", () => {
  test.use({ hasTouch: true });

  test("steady taps on an approval the canvas was over never find it looking ready and doing nothing", async ({ bench }) => {
    test.slow();
    const { page, api } = bench;
    await page.setViewportSize({ width: 390, height: 844 });
    await api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });
    await openApp(bench);
    // The command first and the widget after it, so the waiting card stands where the widget's row is on the canvas.
    await send(page, "chạy lệnh thử");
    const approve = page.locator("[data-host-card='approval'] [data-approve]");
    await expect(approve).toBeVisible({ timeout: 20_000 });
    await send(page, "widget cách ly xin duyệt");
    await expect(page.locator("[data-put-on-canvas^='widget:']")).toBeVisible({ timeout: 20_000 });
    await visitCanvasWidget(page);

    await expect(approve).toHaveAttribute("aria-disabled", "true");
    const spot = middle(await box(approve));
    // Longer than the widget's ground is remembered: the wait ends when the tapping does, not before.
    const began = Date.now();
    for (let tap = 1; Date.now() - began < TAPPING_MS; tap += 1) {
      const tapped = Date.now();
      await page.touchscreen.tap(spot.x, spot.y);
      // Read in one go, so the look does not stretch the time to the next tap.
      const seen = await approve.evaluate((element) => ({ held: element.getAttribute("aria-disabled"), opacity: Number(getComputedStyle(element).opacity) }));
      expect(seen.held, `after tap ${String(tap)}`).toBe("true");
      expect(seen.opacity, "and it looks held").toBeLessThan(1);
      await page.waitForTimeout(Math.max(0, STEADY_MS - (Date.now() - tapped)));
    }
    await expect(page.locator("[data-tool-name='run_command']")).toHaveCount(0);

    await page.waitForTimeout(A_PAUSE_MS);
    await expect(approve).not.toHaveAttribute("aria-disabled", "true");
    expect(await opacity(approve)).toBe(1);
    await page.touchscreen.tap(spot.x, spot.y);
    await expect(page.locator("[data-tool-name='run_command']")).toBeVisible({ timeout: 30_000 });
  });
});

test("a held Delete conversation button looks held", async ({ bench }) => {
  const { page, api } = bench;
  // Narrow, so the question wraps tall enough to lie over the card under it. The stage's drawer has a heading of its own
  // above the transcript, so there the window is shorter too: the transcript follows its end and the card stands higher.
  await page.setViewportSize({ width: 390, height: STAGE_RUN ? 600 : 844 });
  await api("PUT", "/preferences/execution.policy", { value: { ...DEFAULT_EXECUTION_POLICY_CONFIG, mode: "guarded" } });
  await openApp(bench);
  await send(page, "đặt ghi chú");
  await expect(page.locator("[data-widget-role='note'] textarea")).toBeVisible({ timeout: 20_000 });
  const question = page.getByRole("region", { name: "Bạn xác nhận xoá nhé?" });
  const remove = question.getByRole("button", { name: "Xoá hội thoại" });
  await send(page, "xoá hội thoại này");
  await expect(remove).toBeVisible({ timeout: 20_000 });
  // Its lower edge, which is where it lies over the card.
  const arrives = await box(remove);
  const spot = { x: middle(arrives).x, y: arrives.y + arrives.height - 3 };
  await question.getByRole("button", { name: "Giữ hội thoại" }).click();
  await expect(question).toHaveCount(0);

  // The person presses on a widget where the question's button arrives the next time.
  expect(
    await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[data-widget-instance]") != null, spot),
    "a widget stands at that spot",
  ).toBe(true);
  await page.mouse.click(spot.x, spot.y);
  await send(page, "xoá hội thoại này");
  await expect(remove).toHaveAttribute("data-press-held", "true");
  expect(await opacity(remove)).toBeLessThan(1);
  // And it lights up again when it will take a press.
  await expect(remove).not.toHaveAttribute("aria-disabled", "true");
  expect(await opacity(remove)).toBe(1);
});

/** A note with words in one window, saved over by newer words in another, leaving the first window in front. */
async function noteSavedElsewhere(bench: Bench, beforeSave?: () => void): Promise<Locator> {
  const { page } = bench;
  // Short enough that the card does not fit, so the transcript follows its end as a long conversation's does.
  await page.setViewportSize({ width: 1440, height: 560 });
  await openApp(bench);
  await send(page, "đặt ghi chú");
  const note = page.locator("[data-widget-role='note']").last();
  await expect(note.locator("textarea")).toBeVisible({ timeout: 20_000 });
  const draftKept = (window: Page) =>
    window.waitForResponse((response) => response.url().endsWith("/draft") && response.request().method() === "PUT" && response.ok());
  let kept = draftKept(page);
  await note.locator("textarea").fill("Chữ cũ ở cửa sổ một");
  await kept;

  const other = await page.context().newPage();
  await openApp({ ...bench, page: other });
  await other.getByRole("button", { name: /Mở lại cuộc trò chuyện gần nhất/u }).click();
  const otherNote = other.locator("[data-widget-role='note']").last();
  await expect(otherNote.locator("textarea")).toHaveValue("Chữ cũ ở cửa sổ một", { timeout: 20_000 });
  kept = draftKept(other);
  await otherNote.locator("textarea").fill("Chữ mới hơn ở cửa sổ hai");
  await kept;
  beforeSave?.();
  await otherNote.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(otherNote.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");
  await other.close();

  await page.bringToFront();
  return note;
}

test("Save pressed twice does not carry on to save over a note that was saved elsewhere", async ({ bench }) => {
  const { page } = bench;
  const note = await noteSavedElsewhere(bench);
  // The node has told this window of that save, so where Save stood the choice to save over it now does. Pressed twice,
  // as somebody who had been reaching for Save would, neither press replaces the newer words.
  const mine = note.getByRole("button", { name: "Lưu bản của tôi" });
  await expect(mine).toBeVisible({ timeout: 20_000 });
  // The transcript follows its end as the card grows, without being scrolled there.
  await expect(mine).toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(500);
  const choice = middle(await box(mine));
  await page.mouse.click(choice.x, choice.y);
  await page.waitForTimeout(400);
  await page.mouse.click(choice.x, choice.y);
  await page.waitForTimeout(1_000);
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "conflict");
  await expect(note.locator("[data-note-newer]")).toContainText("Chữ mới hơn ở cửa sổ hai");

  // The person reads both, then chooses with one press.
  await page.waitForTimeout(A_PAUSE_MS);
  await expect(mine).not.toHaveAttribute("aria-disabled", "true");
  await mine.click();
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "saved");
  await expect(note.locator("textarea")).toHaveValue("Chữ cũ ở cửa sổ một");
});

test("a plain Save pressed before the window is told of a save elsewhere does not save over it", async ({ bench }) => {
  const { page } = bench;
  const events = await holdNodeEvents(page);
  const note = await noteSavedElsewhere(bench, () => events.hold());
  await note.locator("textarea").hover();
  await page.mouse.wheel(0, 4_000);
  await page.waitForTimeout(500);
  const spot = middle(await box(note.getByRole("button", { name: "Lưu", exact: true })));
  await page.mouse.click(spot.x, spot.y);
  await page.waitForTimeout(400);
  const mine = note.getByRole("button", { name: "Lưu bản của tôi" });
  await expect(mine).toBeVisible();
  // Where the choice stands depends on the fonts of the machine; a second press reaching it too soon does nothing wherever it is.
  const choice = middle(await box(mine));
  await page.mouse.click(choice.x, choice.y);
  await page.waitForTimeout(1_000);
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "conflict");
  await expect(note.locator("[data-note-newer]")).toContainText("Chữ mới hơn ở cửa sổ hai");
  events.release();
  await expect(note.locator("[data-note-status]")).toHaveAttribute("data-note-status", "conflict");
});
