import { expect } from "@playwright/test";

import { composer, send, test } from "./canvas-bench.ts";

/**
 * A widget in its own frame is removed while it is out of view and mounted again when it comes back. What it saved in
 * the meantime has to be what it comes back with.
 */
test("a widget panned out of view comes back with what it last saved", async ({ bench }) => {
  const { page, node, api } = bench;
  await api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await composer(page).waitFor();
  await send(page, "widget cách ly");
  const put = page.locator("[data-put-on-canvas^='widget:']").last();
  await expect(put).toBeVisible({ timeout: 20_000 });
  await put.click();
  const frame = page.locator("[data-canvas-item] [data-widget-frame]");
  await expect(frame).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  const inside = page.frameLocator("[data-canvas-item] [data-widget-frame] iframe");
  await inside.locator("[data-widget-increment]").click();
  await expect(inside.locator("[data-widget-saved-state='saved']")).toBeVisible();
  await expect(inside.locator("[data-widget-count]")).toHaveText("1");

  // Panned far enough that the widget is well past the margin it stays mounted in, then back.
  const stage = (await page.locator("[data-canvas-stage]").boundingBox())!;
  await page.mouse.move(stage.x + 20, stage.y + 20);
  await page.mouse.wheel(0, 4_000);
  await expect(frame).toHaveCount(0);
  await page.mouse.wheel(0, -4_000);

  await expect(frame).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  await expect(inside.locator("[data-widget-count]")).toHaveText("1");
});
