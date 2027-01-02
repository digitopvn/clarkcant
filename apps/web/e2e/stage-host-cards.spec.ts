import { expect, type Locator, type Page } from "@playwright/test";

import { composer, send, test, type Bench } from "./canvas-bench.ts";

/**
 * A card that waits for the person, on the stage with its chat closed.
 *
 * Whatever the window's size and whatever is open over the stage, the card must be there to read, and its answers must
 * be where they can be pressed only once it has been read. A window too small for the whole card shows its start, and
 * the answers come by scrolling through it.
 */

test.use({ stageChat: "closed" });

const approval = (page: Page): Locator => page.locator("[data-host-card='approval']");
const question = (page: Page): Locator => page.locator("[data-host-card='question']");
const ran = (page: Page): Locator => page.getByText("Lệnh thoát với mã 0");

async function openStage({ page, node, api }: Bench, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await api("PUT", "/preferences/experience.shell", { value: "stage" });
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await composer(page).waitFor();
}

/** A widget opened to be worked in, which takes the stage. */
async function openWidget(bench: Bench): Promise<void> {
  await send(bench.page, "widget cách ly");
  await bench.page.locator("[data-open-live]").last().click();
  await expect(bench.page.locator("[data-pin-live] [data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
}

const installWidget = ({ api }: Bench): Promise<unknown> =>
  api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });

/** Whether a press at the middle of it lands on it: nothing is over it, and it is inside what can be seen. */
const pressable = (target: Locator): Promise<boolean> =>
  target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit);
  });

/** What it asks, the command and both answers are on screen together, and the answers take a press. */
async function wholeApproval(page: Page): Promise<void> {
  const card = approval(page);
  await expect(card).toHaveCount(1, { timeout: 20_000 });
  for (const part of [".cc-card-title", "pre", "[data-approve]", "[data-deny]"]) {
    await expect(card.locator(part)).toBeInViewport({ ratio: 1 });
  }
  await expect.poll(() => pressable(card.locator("[data-approve]"))).toBe(true);
  await expect(card.locator("[data-approve]")).not.toHaveAttribute("aria-disabled", "true");
}

for (const [width, height] of [
  [1440, 900],
  [1280, 720],
  [1280, 600],
  [1100, 760],
  [900, 600],
  [800, 600],
  [390, 844],
] as const) {
  test(`at ${String(width)} by ${String(height)} a waiting approval is whole on the stage, and answers`, async ({ bench }) => {
    const { page } = bench;
    await openStage(bench, width, height);
    await send(page, "chạy lệnh thử");
    await wholeApproval(page);
    await approval(page).locator("[data-approve]").click();
    await expect(ran(page)).toBeVisible({ timeout: 30_000 });
  });
}

for (const [width, height] of [
  [844, 390],
  [667, 375],
  [568, 320],
  [375, 420],
  [320, 480],
] as const) {
  test(`at ${String(width)} by ${String(height)} a waiting approval is shown from its start, and answers once read through`, async ({ bench }) => {
    const { page } = bench;
    await openStage(bench, width, height);
    await send(page, "chạy lệnh thử");
    const card = approval(page);
    await expect(card).toHaveCount(1, { timeout: 20_000 });
    await expect(card.locator(".cc-card-title")).toBeInViewport({ ratio: 1 });
    await expect(card.locator("pre")).toBeInViewport({ ratio: 1 });
    // The answers are after what they answer: they are not on screen until the card has been scrolled through.
    await expect(card.locator("[data-approve]")).not.toBeInViewport({ ratio: 1 });
    // A person reads the start of it before scrolling on.
    await page.waitForTimeout(1_000);
    await page.mouse.move(width / 2, height / 2);
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, 120);
        return pressable(card.locator("[data-approve]"));
      })
      .toBe(true);
    await expect(card.locator("[data-approve]")).not.toHaveAttribute("aria-disabled", "true");
    await card.locator("[data-approve]").click();
    await expect(ran(page)).toBeVisible({ timeout: 30_000 });
  });
}

for (const [width, height] of [
  [1440, 900],
  [1280, 720],
  [800, 600],
  [390, 844],
] as const) {
  test(`at ${String(width)} by ${String(height)} an approval and a question stay readable over an open widget`, async ({ bench }) => {
    const { page } = bench;
    await installWidget(bench);
    await openStage(bench, width, height);
    await openWidget(bench);
    await send(page, "chạy lệnh thử");
    await wholeApproval(page);
    // The widget is still open: the card has its room first, and nothing was closed for it.
    await expect(page.locator("[data-pin-live] [data-widget-frame]")).toHaveCount(1);
    await approval(page).locator("[data-deny]").click();
    await expect(approval(page).locator("[data-approval-decision='denied']")).toHaveCount(1, { timeout: 20_000 });

    await send(page, "thử hỏi tôi");
    const asked = question(page).last();
    await expect(asked).toBeVisible({ timeout: 20_000 });
    await expect(asked.locator(".cc-card-title")).toBeInViewport({ ratio: 1 });
    const answers = asked.locator("[data-question-option], [data-question-answer]");
    await expect(answers.first()).toBeInViewport({ ratio: 1 });
    await expect.poll(() => pressable(answers.first())).toBe(true);
    // A person reads the question before answering. Drawn where the widget was, its answers take a press only once the
    // host has given them that moment.
    await page.waitForTimeout(1_500);
    await expect(answers.first()).not.toHaveAttribute("aria-disabled", "true");
    await answers.first().click();
    await expect(asked).toHaveAttribute("data-answered", "true", { timeout: 20_000 });
  });
}

test("closing the chat on a phone leaves a waiting approval where it can be read and answered", async ({ bench }) => {
  const { page } = bench;
  await openStage(bench, 390, 844);
  await page.locator('[data-stage-chat-toggle="true"]').click();
  await send(page, "chạy lệnh thử");
  await expect(approval(page)).toHaveCount(1, { timeout: 20_000 });
  await page.locator('[data-stage-chat-close="true"]').click();
  await wholeApproval(page);
});

test("a card that arrives on a wide window is still whole after the window is made short", async ({ bench }) => {
  const { page } = bench;
  await openStage(bench, 1440, 900);
  await send(page, "chạy lệnh thử");
  await wholeApproval(page);
  await page.setViewportSize({ width: 1280, height: 600 });
  await wholeApproval(page);
  await page.setViewportSize({ width: 800, height: 600 });
  await wholeApproval(page);
});
