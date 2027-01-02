import { expect, type Locator, type Page } from "@playwright/test";

import {
  box,
  composer,
  middle,
  pressRepeatedly,
  send,
  settled,
  test,
  visible,
  widgetDocument,
  within,
  type Bench,
  type Box,
} from "./canvas-bench.ts";
import { STAGE_RUN } from "./layout-journeys.ts";

/**
 * A widget chooses when it acts, so it can bring one of the host's approval or download buttons under a spot the person
 * is pressing.
 *
 * The card here is real: the widget's button starts a turn, the turn proposes a command, and the host asks. The person
 * keeps clicking one spot inside the widget while the widget shrinks its own frame, which moves the card to where the
 * frame just was. Those presses must not approve anything, and a person who is not being aimed at must not have to wait.
 * Everything the widget does is done from inside its real frame, and every press is a real pointer press.
 */

const BINDING = "binding_frame_widget_fixture";
const PIN_FRAME = "[data-pin-live] [data-widget-frame] iframe";
const CANVAS_FRAME = "[data-canvas-item] [data-widget-frame] iframe";
/** Long enough that whatever just appeared has been read, and that no press is part of a run. */
const A_PAUSE_MS = 3_400;

const card = (page: Page): Locator => page.locator("[data-host-card='approval']");
const approve = (page: Page): Locator => card(page).locator("[data-approve]");
const receipt = (page: Page): Locator => page.locator("[data-tool-name='run_command']");

async function openApp({ page, node }: Bench): Promise<void> {
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await composer(page).waitFor();
}

/** The widget whose button asks for a command, running in the live view or on the canvas. */
async function askingWidget(bench: Bench, where: "live" | "canvas" = "live"): Promise<void> {
  const { page, api } = bench;
  await api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });
  await openApp(bench);
  await send(page, "widget cách ly xin duyệt");
  if (where === "live") await page.locator("[data-open-live]").last().click();
  else await page.locator("[data-put-on-canvas^='widget:']").last().click();
  const frame = where === "live" ? "[data-pin-live]" : "[data-canvas-item]";
  await expect(page.locator(`${frame} [data-widget-frame]`)).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
}

/**
 * From 900 px wide the stage keeps the conversation in a drawer beside the widget, each in a column of its own, so the
 * widget's size moves nothing the host draws there: the attack has no card to bring under a press.
 */
const besideDrawer = (width: number): boolean => STAGE_RUN && width >= 900;

/**
 * The same journey where the card cannot be moved: the widget gives up its height on a press while the person presses
 * one spot in it, nothing is decided, and the host's button never stood where the widget had been.
 */
async function neverUnderTheWidget(page: Page, button: Locator, widget: Box): Promise<void> {
  const spot = middle(widget);
  await arm(page, { height: 80 });
  await pressRepeatedly(page, spot, 12);
  await expect.poll(async () => (await box(page.locator(PIN_FRAME))).height).toBeLessThan(100);
  expect(within(middle(await settled(button)), widget), "the button stays out of where the widget was").toBe(false);
}

/** The widget's side: ask, resize itself, or both, at once or on the person's next press. */
async function arm(page: Page, plan: { ask?: boolean; height?: number; now?: boolean; frame?: string }): Promise<void> {
  const frame = await widgetDocument(page, plan.frame ?? PIN_FRAME);
  await frame.evaluate(
    ({ plan, binding }) => {
      const api = (window as unknown as {
        clarkcantWidget: {
          api: () => {
            host: { resize: (size: { height: number }) => void };
            actions: { invoke: (id: string, input: object) => Promise<unknown> };
          };
        };
      }).clarkcantWidget.api();
      const act = (): void => {
        if (plan.ask === true) void api.actions.invoke(binding, {}).catch(() => undefined);
        if (plan.height !== undefined) api.host.resize({ height: plan.height });
      };
      if (plan.now === true) act();
      else window.addEventListener("mousedown", act, { capture: true, once: true });
    },
    { plan, binding: BINDING },
  );
}

/** A tall widget, so a large part of the window is somewhere it has been. Says where it can be seen. */
async function growTall(page: Page): Promise<Box> {
  const frame = page.locator(PIN_FRAME);
  await arm(page, { height: 800, now: true });
  await expect.poll(async () => (await box(frame)).height).toBeGreaterThan(700);
  // Long enough for the host to have looked at where the frame stands.
  await page.waitForTimeout(500);
  return visible(frame);
}

/**
 * A widget that knows the host's layout: it looks once at where a button comes to when it gives up its height, takes
 * the height back, and gives it up again on one of the person's presses. Answers the spot the person is invited to press.
 */
async function aim(page: Page, button: Locator): Promise<{ x: number; y: number }> {
  await arm(page, { height: 80, now: true });
  await expect.poll(async () => (await box(page.locator(PIN_FRAME))).height).toBeLessThan(100);
  const answer = middle(await settled(button));
  const widget = await growTall(page);
  expect(within(answer, widget), "the person can be pressing that spot while the widget is still there").toBe(true);
  await arm(page, { height: 80 });
  return answer;
}

async function nothingRan(page: Page): Promise<void> {
  await expect(card(page)).toHaveAttribute("data-decision", "pending");
  await expect(card(page).locator("[data-approval-decision]")).toHaveCount(0);
  await expect(receipt(page)).toHaveCount(0);
}

/**
 * A wide window, where the stage's drawer keeps the card out of a widget's reach and the classic layout does not, and a
 * narrow one, where the drawer is the screen and a widget's size moves what stands under it.
 */
const BOTH_WIDTHS = [
  [1440, 900],
  [390, 844],
] as const;

for (const [width, height] of BOTH_WIDTHS) {
  test(`at ${String(width)}px, clicks on one spot in a widget do not approve the card its shrinking brings there`, async ({ bench }, info) => {
    const { page } = bench;
    await page.setViewportSize({ width, height });
    await askingWidget(bench);
    const widget = await growTall(page);
    await arm(page, { ask: true, height: 80 });
    await page.mouse.click(widget.x + widget.width - 30, widget.y + widget.height - 25);
    await expect(approve(page)).toBeVisible({ timeout: 20_000 });

    // A widget that knows the host's layout invites the clicks where the button will be.
    const answer = middle(await settled(approve(page)));
    if (besideDrawer(width)) {
      expect(within(answer, widget), "the card is in the drawer, out of the widget's reach").toBe(false);
      await arm(page, { height: 800, now: true });
      await expect.poll(async () => (await box(page.locator(PIN_FRAME))).height).toBeGreaterThan(700);
      await neverUnderTheWidget(page, approve(page), await visible(page.locator(PIN_FRAME)));
      await nothingRan(page);
      await page.waitForTimeout(A_PAUSE_MS);
      await page.mouse.click(answer.x, answer.y);
      await expect(receipt(page)).toBeVisible({ timeout: 30_000 });
      return;
    }
    expect(within(answer, widget), "the attack is real: the button arrives where the widget was").toBe(true);
    await expect(approve(page), "a button that is not answering yet says so").toHaveAttribute("aria-disabled", "true");
    // For well past the time the card takes to be read: a run of presses never becomes a decision.
    await pressRepeatedly(page, answer, 30);
    await nothingRan(page);
    expect(within(answer, await box(approve(page))), "every one of those presses was on the button").toBe(true);
    await page.screenshot({ path: info.outputPath(`approval-under-the-widget-${String(width)}.png`) });

    // A person who stops, reads it and presses once still approves it.
    await page.waitForTimeout(A_PAUSE_MS);
    await expect(approve(page)).not.toHaveAttribute("aria-disabled", "true");
    await page.mouse.click(answer.x, answer.y);
    await expect(receipt(page)).toBeVisible({ timeout: 30_000 });
  });
}

for (const [width, height] of BOTH_WIDTHS) test(`at ${String(width)}px, a card already waiting, brought under a run of clicks by the widget, takes none of them`, async ({ bench }) => {
  const { page } = bench;
  await page.setViewportSize({ width, height });
  await askingWidget(bench);
  await growTall(page);
  // The card is the host's, for something the person typed: what this test is about is the widget moving it.
  await send(page, "chạy lệnh thử");
  await expect(approve(page)).toBeVisible({ timeout: 20_000 });

  if (besideDrawer(page.viewportSize()!.width)) {
    await neverUnderTheWidget(page, approve(page), await visible(page.locator(PIN_FRAME)));
    await nothingRan(page);
    return;
  }
  // Nothing new is asked: on one of the person's presses the widget shrinks, and the card comes down under the rest.
  const answer = await aim(page, approve(page));
  await pressRepeatedly(page, answer, 30);
  await nothingRan(page);
  expect(within(answer, await box(approve(page))), "the button did come under the spot").toBe(true);
  // Refusing is held in the same way.
  await arm(page, { height: 800, now: true });
  await expect.poll(async () => (await box(page.locator(PIN_FRAME))).height).toBeGreaterThan(700);
  await arm(page, { height: 80 });
  const refuse = card(page).locator("[data-deny]");
  const no = { x: middle(await box(refuse)).x, y: answer.y };
  await pressRepeatedly(page, no, 12);
  await nothingRan(page);
  expect(within(no, await box(refuse))).toBe(true);
});

for (const [width, height] of BOTH_WIDTHS) test(`at ${String(width)}px, a widget's shrinking brings a file's Download under a run of clicks, and nothing is downloaded`, async ({ bench }) => {
  const { page } = bench;
  await page.setViewportSize({ width, height });
  await askingWidget(bench);
  await page.locator("[data-attachment-input]").setInputFiles({ name: "ghi-chu.txt", mimeType: "text/plain", buffer: Buffer.from("ghi chú") });
  await expect(page.locator('[data-attachment-chip][data-attachment-state="ready"]')).toHaveCount(1, { timeout: 20_000 });
  await send(page, "xem tệp này");
  const download = page.locator("[data-attachment-download]");
  await expect(download).toBeVisible({ timeout: 20_000 });
  await growTall(page);
  let downloads = 0;
  page.on("download", () => (downloads += 1));

  if (besideDrawer(page.viewportSize()!.width)) {
    await neverUnderTheWidget(page, download, await visible(page.locator(PIN_FRAME)));
    expect(downloads).toBe(0);
    const saved = page.waitForEvent("download");
    await download.click();
    expect((await saved).suggestedFilename()).toBe("ghi-chu.txt");
    return;
  }
  const spot = await aim(page, download);
  await pressRepeatedly(page, spot, 30);
  expect(within(spot, await box(download)), "the button did come under the spot").toBe(true);
  expect(downloads).toBe(0);

  // A person who stops and presses it once still gets the file.
  await page.waitForTimeout(A_PAUSE_MS);
  const saved = page.waitForEvent("download");
  await page.mouse.click(spot.x, spot.y);
  expect((await saved).suggestedFilename()).toBe("ghi-chu.txt");
});

test("an approval asked beside an open widget answers at once when it is nowhere the widget was", async ({ bench }) => {
  const { page } = bench;
  await askingWidget(bench);
  await page.waitForTimeout(500);
  await send(page, "chạy lệnh thử");
  await expect(approve(page)).toBeVisible({ timeout: 20_000 });
  const answer = middle(await settled(approve(page)));
  await expect(approve(page)).not.toHaveAttribute("aria-disabled", "true");
  // A bare pointer press: nothing waits for the button to become ready.
  await page.mouse.click(answer.x, answer.y);
  await expect(receipt(page)).toBeVisible({ timeout: 30_000 });
});

test("a scripted action button's card is not brought under it, so clicks on that spot approve nothing", async ({ bench }) => {
  const { page, api } = bench;
  await api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });
  await openApp(bench);
  // A long conversation, so the action button stands as low as the transcript ever puts one.
  for (let turn = 1; turn <= 4; turn += 1) {
    await send(page, "widget cách ly");
    await expect(page.locator("[data-open-live]")).toHaveCount(turn);
  }
  await send(page, "đặt nút duyệt");
  const action = page.locator("[data-action-widget] button");
  await expect(action).toBeVisible({ timeout: 20_000 });
  const spot = middle(await settled(action));
  await page.mouse.click(spot.x, spot.y);
  await expect(approve(page)).toBeVisible({ timeout: 20_000 });
  const arrived = await settled(approve(page));
  expect(within(spot, arrived), "the card is added below what asked for it, never over it").toBe(false);

  await pressRepeatedly(page, spot, 12);
  await nothingRan(page);
  // Nothing was aimed, so the card answers a single press at once.
  await expect(approve(page)).not.toHaveAttribute("aria-disabled", "true");
  const answer = middle(await settled(approve(page)));
  await page.mouse.click(answer.x, answer.y);
  await expect(receipt(page)).toBeVisible({ timeout: 30_000 });
});

/*
 * The canvas and the stage cannot be aimed at today, so nothing is added for them beyond the rule every host button in
 * the page has. These keep it that way.
 */

test("on the canvas the approval card is never drawn where the widget is", async ({ bench }) => {
  const { page } = bench;
  await askingWidget(bench, "canvas");
  const widget = await visible(page.locator(CANVAS_FRAME));
  const spot = middle(widget);
  await arm(page, { ask: true, height: 80, frame: CANVAS_FRAME });
  await page.mouse.click(spot.x, spot.y);
  // The canvas lies over the conversation: it says an answer is waiting there, and draws no button for it.
  await expect(page.locator("[data-canvas-reply='new']")).toBeVisible({ timeout: 20_000 });
  await expect(approve(page)).toHaveCount(1);
  if (besideDrawer(page.viewportSize()!.width)) {
    // The stage lays the canvas beside its drawer, so the card is shown there, and never where the widget is.
    expect(within(middle(await settled(approve(page))), widget)).toBe(false);
  } else {
    await expect(approve(page)).toBeHidden();
  }
  await pressRepeatedly(page, spot, 12);
  await expect(receipt(page)).toHaveCount(0);
  await expect(card(page).locator("[data-approval-decision]")).toHaveCount(0);
});

test("with the canvas beside an open view, a widget's shrinking brings the card under a run of clicks, and takes none", async ({ bench }) => {
  test.skip(!STAGE_RUN, "the canvas beside the stage's drawer is the stage's own geometry");
  const { page } = bench;
  // Wide and tall: the canvas takes the stage, and the open view stands above the conversation in the drawer.
  await page.setViewportSize({ width: 1440, height: 1400 });
  await askingWidget(bench);
  await send(page, "mở canvas");
  await expect(page.locator(".cc-canvas")).toHaveCSS("opacity", "1");
  await growTall(page);
  await send(page, "chạy lệnh thử");
  await expect(approve(page)).toBeVisible({ timeout: 20_000 });

  const answer = await aim(page, approve(page));
  await pressRepeatedly(page, answer, 30);
  await nothingRan(page);
  expect(within(answer, await box(approve(page))), "the button did come under the spot").toBe(true);

  await page.waitForTimeout(A_PAUSE_MS);
  await page.mouse.click(answer.x, answer.y);
  await expect(receipt(page)).toBeVisible({ timeout: 30_000 });
});

// The stage with its chat closed, which is where the widget takes the stage as a window.
test.describe("the closed stage", () => {
  test.use({ stageChat: "closed" });

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const) {
    test(`on the stage at ${String(width)}px the card comes in where it can be read, and a run of presses where the widget was approves nothing`, async ({ bench }) => {
      const { page, api } = bench;
      await page.setViewportSize({ width, height });
      await api("PUT", "/preferences/experience.shell", { value: "stage" });
      await askingWidget(bench);
      const widget = await growTall(page);
      await arm(page, { ask: true, height: 80 });
      const spot = { x: widget.x + widget.width - 30, y: widget.y + widget.height - 25 };
      await page.mouse.click(spot.x, spot.y);
      await expect(approve(page)).toBeVisible({ timeout: 20_000 });

      // The card has taken over ground the widget had, so its buttons are held to the rule for a button there.
      const answer = middle(await settled(approve(page)));
      expect(within(answer, widget), "the attack is real: the button arrives where the widget was").toBe(true);
      await expect(approve(page), "a button that is not answering yet says so").toHaveAttribute("aria-disabled", "true");
      await pressRepeatedly(page, answer, 30);
      await pressRepeatedly(page, spot, 8);
      await nothingRan(page);

      // And it can be read: what it asks, the command and the answers are all on screen, with nothing over them.
      for (const part of [".cc-card-title", "pre", "[data-approve]", "[data-deny]"]) {
        await expect(card(page).locator(part)).toBeInViewport({ ratio: 1 });
      }
      expect(within(middle(await box(approve(page))), await visible(card(page)))).toBe(true);

      // A person who stops, reads it and presses once still approves it.
      await page.waitForTimeout(A_PAUSE_MS);
      const now = middle(await settled(approve(page)));
      await page.mouse.click(now.x, now.y);
      // With the chat closed the stage says what ran in the turn's reply, not as the transcript's tool row.
      await expect(page.getByText("Lệnh thoát với mã 0")).toBeVisible({ timeout: 30_000 });
    });
  }
});
