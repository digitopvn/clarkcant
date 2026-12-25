import { expect, type Page } from "@playwright/test";

import { composer, send, test, type Bench } from "./canvas-bench.ts";

/**
 * What a sandboxed widget is told when it asks the host for something, and who decides.
 *
 * The calls are made from inside the real frame. A pin request pins nothing: the host asks the person outside the frame,
 * and only their press pins. What the app does nothing with is answered as unsupported.
 */

interface Asked {
  pin: { status: string; code?: string };
  event: { status: string; code?: string };
  suspends: boolean;
}

/** Ask the host from inside the widget's own document, as its code would. */
async function askFromFrame(page: Page): Promise<Asked> {
  const handle = await page.locator("[data-canvas-item] [data-widget-frame] iframe").elementHandle();
  const frame = await handle?.contentFrame();
  if (frame === null || frame === undefined) throw new Error("no frame");
  return frame.evaluate(() => {
    const api = (window as unknown as {
      clarkcantWidget: {
        api: () => {
          host: { requestPin: () => Asked["pin"] };
          events: { emit: (name: string, payload: Record<string, unknown>) => Asked["event"] };
          lifecycle: { canSuspend: () => boolean };
        };
      };
    }).clarkcantWidget.api();
    return { pin: api.host.requestPin(), event: api.events.emit("fixture.asked", {}), suspends: api.lifecycle.canSuspend() };
  });
}

/** The frame package installed, its widget composed and put on the canvas without being pinned. */
async function frameOnCanvas({ page, node, api }: Bench): Promise<string> {
  await api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await composer(page).waitFor();
  await send(page, "widget cách ly");
  const put = page.locator("[data-put-on-canvas^='widget:']").last();
  await expect(put).toBeVisible({ timeout: 20_000 });
  const instanceId = (await put.getAttribute("data-put-on-canvas"))!.slice("widget:".length);
  await put.click();
  await expect(page.locator("[data-canvas-item] [data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  return instanceId;
}

async function isPinned({ api }: Bench, instanceId: string): Promise<boolean> {
  const { conversations } = await api<{ conversations: { conversationId: string }[] }>("GET", "/conversations");
  for (const conversation of conversations) {
    const timeline = await api<{ pins: { instanceId: string }[] }>("GET", `/conversations/${conversation.conversationId}/timeline`);
    if (timeline.pins.some((pin) => pin.instanceId === instanceId)) return true;
  }
  return false;
}

test("a widget that asks to be pinned is pinned only when the person says so", async ({ bench }) => {
  const { page } = bench;
  const instanceId = await frameOnCanvas(bench);

  const answered = await askFromFrame(page);
  expect(answered.pin).toEqual({ status: "sent" });
  expect(answered.event).toMatchObject({ status: "unsupported", code: "EVENTS_UNSUPPORTED" });
  expect(answered.suspends).toBe(false);

  const question = page.locator("[data-canvas-item] [data-widget-pin-request]");
  await expect(question).toBeInViewport({ ratio: 1 });
  expect(await isPinned(bench, instanceId), "asking pins nothing").toBe(false);

  const accept = question.locator("[data-widget-pin-accept]");
  await expect(accept).toHaveAttribute("aria-disabled", "false");
  await accept.click();
  await expect(question).toHaveCount(0);
  await expect.poll(() => isPinned(bench, instanceId)).toBe(true);
});

test("Not now holds, so a widget cannot ask over and over", async ({ bench }) => {
  const { page } = bench;
  const instanceId = await frameOnCanvas(bench);

  await askFromFrame(page);
  const question = page.locator("[data-canvas-item] [data-widget-pin-request]");
  await question.locator("[data-widget-pin-decline]").click();
  await expect(question).toHaveCount(0);
  await askFromFrame(page);
  // Messages arrive in order, so a later one answered means the second request has been dealt with.
  const inside = page.frameLocator("[data-canvas-item] [data-widget-frame] iframe");
  await inside.locator("[data-widget-increment]").click();
  await expect(inside.locator("[data-widget-saved-state='saved']")).toBeVisible();
  await expect(question).toHaveCount(0);
  expect(await isPinned(bench, instanceId)).toBe(false);
});
