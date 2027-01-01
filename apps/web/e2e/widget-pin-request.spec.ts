import { expect, type Page } from "@playwright/test";

import { frameOnCanvas, isPinned, test } from "./canvas-bench.ts";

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

test("the host's questions about a link and about a file are in sight on a canvas item", async ({ bench }) => {
  const { page } = bench;
  await frameOnCanvas(bench);
  const handle = await page.locator("[data-canvas-item] [data-widget-frame] iframe").elementHandle();
  const frame = await handle?.contentFrame();
  if (frame === null || frame === undefined) throw new Error("no frame");
  const ask = (what: "link" | "file") =>
    frame.evaluate((kind) => {
      const api = (window as unknown as {
        clarkcantWidget: { api: () => { host: { openExternal: (url: string) => void }; artifacts: { pick: () => Promise<unknown> } } };
      }).clarkcantWidget.api();
      if (kind === "link") api.host.openExternal("https://docs.example.test/guide");
      else void api.artifacts.pick().catch(() => undefined);
    }, what);

  // A canvas item has a fixed height and its body scrolls: what has to be in sight is the question and its answers.
  await ask("link");
  const link = page.locator("[data-canvas-item] [data-widget-link]");
  await expect(link.locator("[data-widget-link-address]")).toBeInViewport({ ratio: 1 });
  await expect(link.locator("[data-widget-link-open]")).toBeInViewport({ ratio: 0.9 });
  await link.locator("[data-widget-link-close]").click();
  await expect(link).toHaveCount(0);

  await ask("file");
  const file = page.locator("[data-canvas-item] [data-artifact-prompt]");
  await expect(file.locator("[data-artifact-title]")).toBeInViewport({ ratio: 1 });
  // This question is taller than a small item, so its button may need the item's own scroll to be seen whole.
  await expect(file.locator("[data-artifact-choose]")).toBeInViewport();
});
