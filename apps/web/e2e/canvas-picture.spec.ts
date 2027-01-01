import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";

import { startOwnNode } from "./own-node.ts";

/**
 * A picture of the canvas taken while it is being spoken to: the numbers a person can say, a chosen thing's outline and
 * the keyboard's ring are all on the screen, and the picture has to be the one taken before any of them was.
 */
type Clip = { x: number; y: number; width: number; height: number };

/** The canvas the way an export takes it (`withoutChrome`). */
async function picture(page: Page, clip: Clip): Promise<Buffer> {
  const root = page.locator("[data-canvas='true']");
  await root.evaluate((canvas) => {
    canvas.setAttribute("data-canvas-capturing", "true");
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const taken = await page.screenshot({ clip, animations: "disabled", caret: "hide" });
  await root.evaluate((canvas) => canvas.removeAttribute("data-canvas-capturing"));
  return taken;
}

test("a picture taken while the canvas is spoken to holds no number, outline or focus ring", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  const node = await startOwnNode("canvas picture", { CC_DIRECTORY_INDEX: join(process.cwd(), "apps", "web", "e2e", "fixtures", "directory.json") });
  try {
    const authorized = { authorization: `Bearer ${node.localToken}`, "content-type": "application/json" };
    const { scene } = (await (await fetch(`${node.origin}/workspace`, { headers: authorized })).json()) as { scene: { sceneId: string; cursor: string } };
    const added = await fetch(`${node.origin}/workspace/scenes/${scene.sceneId}/commands`, {
      method: "POST", headers: authorized,
      body: JSON.stringify({
        v: 1, clientId: "client_elsewhere", after: scene.cursor,
        commands: ["Một", "Hai"].map((title, index) => ({
          v: 1, commandId: `cmd_picture${String(index)}`, base: scene.cursor, type: "item.add", itemId: `sitem_p${String(index)}`,
          target: { kind: "note" }, title, note: `Lời ${title}`, position: { x: index * 310, y: 0 }, size: { width: 280, height: 180 },
        })),
      }),
    });
    expect(added.ok, await added.text()).toBe(true);
    await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
    await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
    await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
    await page.keyboard.press("Control+Backslash");
    await expect(page.locator("[data-canvas-item]")).toHaveCount(2);
    await page.waitForTimeout(500);
    const places = () => page.locator("[data-canvas-item]").evaluateAll((items) => items.map((item) => {
      const { x, y, width, height } = item.getBoundingClientRect();
      return { x, y, width, height };
    }));
    const before = await places();
    // Both things and the space around them, where a number and an outline are drawn.
    const [left, right] = [before[0]!, before[1]!];
    const clip = { x: Math.floor(left.x) - 20, y: Math.floor(left.y) - 20, width: Math.ceil(right.x + right.width - left.x) + 40, height: Math.ceil(left.height) + 40 };
    const plain = await picture(page, clip);

    await page.locator('[data-voice-open="true"]').click();
    await expect(page.locator("[data-canvas-chrome='number']")).toHaveText(["1", "2"], { timeout: 20_000 });
    await page.locator('[data-canvas-item="sitem_p0"]').focus();
    await page.keyboard.press("Space");
    await expect(page.locator("[data-canvas-chrome='outline']")).toHaveCount(1);
    await page.waitForTimeout(500);
    expect(await places(), "nothing moved, so the two pictures are of the same thing").toEqual(before);
    const shown = await page.screenshot({ clip, animations: "disabled", caret: "hide" });
    expect(shown.equals(plain), "the numbers and the outline are on the screen").toBe(false);
    expect((await picture(page, clip)).equals(plain), "and not in the picture").toBe(true);
  } finally {
    await page.close();
    await node.stop();
  }
});
