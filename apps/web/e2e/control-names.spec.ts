import { expect, type Page } from "@playwright/test";

import { SETTINGS_TABS } from "@clarkcant/contracts";

import { note, openCanvas, send, test } from "./canvas-bench.ts";
import { openOrb } from "./orb-harness.ts";

/**
 * What a screen reader is given for every control, read from the browser's own accessibility tree. It names whatever is
 * on the screen, so a control added later is held to this too. It says nothing about how a real screen reader sounds.
 */
const CONTROLS = new Set([
  "button", "checkbox", "combobox", "link", "listbox", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "radio",
  "searchbox", "slider", "spinbutton", "switch", "tab", "textbox",
]);

/** How many controls there are, and the ones that would be read out as a role and nothing else. */
async function controlsNow(page: Page): Promise<{ found: number; unnamed: string[] }> {
  const session = await page.context().newCDPSession(page);
  try {
    const { nodes } = await session.send("Accessibility.getFullAXTree");
    const all = nodes.filter(({ ignored, role }) => !ignored && CONTROLS.has(String(role?.value)));
    const unnamed: string[] = [];
    for (const { role, name, backendDOMNodeId } of all) {
      if (String(name?.value ?? "").trim() !== "") continue;
      const element = backendDOMNodeId === undefined ? "" : (await session.send("DOM.getOuterHTML", { backendNodeId: backendDOMNodeId })).outerHTML;
      unnamed.push(`${String(role?.value)}: ${element.slice(0, 160)}`);
    }
    return { found: all.length, unnamed };
  } finally {
    await session.detach();
  }
}

/** The same, once what the screen asked the node for has arrived: two looks in a row that find as much. */
async function controls(page: Page): Promise<{ found: number; unnamed: string[] }> {
  let before = await controlsNow(page);
  await expect.poll(async () => {
    const last = before.found;
    before = await controlsNow(page);
    return before.found === last;
  }, { intervals: [600] }).toBe(true);
  return before;
}

test("every control in the chat, on the canvas, in each settings tab and on the Orb has a name to read out", async ({ bench }) => {
  test.setTimeout(120_000);
  const { page } = bench;
  const seen: Record<string, number> = {};
  const check = async (where: string): Promise<void> => {
    const { found, unnamed } = await controls(page);
    seen[where] = found;
    expect.soft(unnamed, where).toEqual([]);
  };

  await openCanvas(bench, note("sea", "Ảnh biển", -300), note("plan", "Kế hoạch", 0), note("menu", "Thực đơn", 300));
  await check("canvas");
  await page.locator("[data-canvas-item='sitem_plan']").click();
  await check("canvas, one thing chosen");
  await page.locator("[data-canvas-tool='list']").click();
  await expect(page.locator("[data-canvas-row]")).toHaveCount(3);
  await check("canvas as a list");
  await page.keyboard.press("Escape");

  await send(page, "đóng canvas");
  await expect(page.locator("[data-canvas-item]")).toHaveCount(0);
  await send(page, "hỏi tôi một câu");
  await expect(page.locator("[data-host-card='question']").last()).toBeVisible({ timeout: 20_000 });
  await check("chat with a question");

  await page.locator("[data-settings='true']").click();
  for (const tab of SETTINGS_TABS) {
    await page.locator(`#cc-tab-${tab}`).click();
    await expect(page.locator(`#cc-tabpanel-${tab}`)).toBeVisible();
    await check(`settings, ${tab}`);
  }
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-modal='true']")).toHaveCount(0);

  await openOrb(page);
  await check("Orb");

  for (const [where, found] of Object.entries(seen)) expect(found, `controls read in: ${where}`).toBeGreaterThan(2);
});
