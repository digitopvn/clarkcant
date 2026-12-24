import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { type Browser, type BrowserContext, type Locator, type Page, expect, test } from "@playwright/test";

import { type OwnNode, startOwnNode } from "./own-node.ts";

/**
 * A person introduces two of their computers to each other, sitting at both screens.
 *
 * Two nodes in processes of their own on this host, each serving its page to a browser of its own: nothing is shared
 * between the two but the code the person carries over and the requests one node makes to the other.
 */

const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");

let desk: OwnNode;
let studio: OwnNode;
const contexts: BrowserContext[] = [];

test.beforeAll(async () => {
  mkdirSync(EVIDENCE, { recursive: true });
  desk = await startOwnNode("Desk");
  studio = await startOwnNode("Studio");
});
test.afterEach(async () => {
  for (const context of contexts.splice(0)) await context.close();
});
test.afterAll(async () => {
  await desk.stop();
  await studio.stop();
});

/** The owner's devices in Settings, in the app on that computer or, `signedIn`, in a browser that signed in to it. */
async function machinesAt(browser: Browser, node: OwnNode, signedIn = false): Promise<{ page: Page; section: Locator }> {
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  contexts.push(context);
  const page = await context.newPage();
  const link = signedIn
    ? ((await node.cli("web", "code")) as { links: string[] }).links[0]
    : `${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`;
  await page.goto(link ?? "");
  const start = page.locator("[data-onboarding-start]");
  await expect(start.or(page.locator("[data-composer]"))).toBeVisible({ timeout: 20_000 });
  if (await start.isVisible()) await start.click();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-devices").click();
  const section = page.locator('[data-machines="known"]');
  await expect(section).toBeVisible({ timeout: 20_000 });
  return { page, section };
}

const outcome = (section: Locator): Locator => section.locator("[data-machines-outcome]");

test("two computers are paired with a code, once the person compared them on both screens", async ({ browser }) => {
  const here = await machinesAt(browser, desk);
  const there = await machinesAt(browser, studio, true);
  await expect(here.section.locator("[data-machines-none]")).toBeVisible();

  // Both listen on this host alone, so each is told how the other reaches it.
  await here.section.locator("[data-machine-make]").click();
  await expect(outcome(here.section)).toHaveAttribute("data-machines-outcome", "failed");
  await expect(here.section.locator("[data-machine-code]")).toHaveCount(0);
  await here.section.locator("[data-machine-address]").fill(desk.origin);
  await here.section.locator("[data-machine-make]").click();
  const code = (await here.section.locator("[data-machine-code]").textContent()) ?? "";
  expect(code).toMatch(/^clark-pair-/u);

  await there.section.locator("[data-machine-address]").fill(studio.origin);
  await there.section.locator("[data-machine-join-code]").fill(code.slice(0, 30));
  await there.section.locator("[data-machine-join]").click();
  await expect(outcome(there.section)).toHaveAttribute("data-machines-outcome", "failed");
  await there.section.locator("[data-machine-join-code]").fill(code);
  await there.section.locator("[data-machine-join-code]").press("Enter");
  await expect(outcome(there.section)).toHaveAttribute("data-machines-outcome", "done");
  await expect(outcome(there.section)).toContainText("Desk");
  await expect(there.section.locator("[data-machine-join-code]")).toHaveValue("");

  // The other screen learns of it by itself, and both show the same number.
  const studioHere = here.section.locator('[data-machine="Studio"]');
  const deskThere = there.section.locator('[data-machine="Desk"]');
  await expect(studioHere).toHaveAttribute("data-machine-state", "waiting", { timeout: 10_000 });
  await expect(deskThere).toHaveAttribute("data-machine-state", "waiting");
  const number = studioHere.locator('[data-machine-print="number"]');
  await expect(number).toHaveText(/^\d{4}(?: \d{4}){4}$/u);
  await expect(deskThere.locator('[data-machine-print="number"]')).toHaveText((await number.textContent()) ?? "");
  // The window behind draws its opening slowly, so the picture is taken with every animation at its end.
  await here.section.scrollIntoViewIfNeeded();
  await here.section.screenshot({ path: join(EVIDENCE, "paired-machines-compare.png"), animations: "disabled" });

  // Nothing a person reads names a node or shows its id.
  for (const { section } of [here, there]) expect(await section.innerText()).not.toMatch(/node_|\bnode\b|\bpeer\b/iu);

  await studioHere.locator("[data-machine-confirm]").click();
  await expect(studioHere).toHaveAttribute("data-machine-state", "trusted");
  await expect(deskThere).toHaveAttribute("data-machine-state", "waiting");
  await deskThere.locator("[data-machine-confirm]").press("Enter");
  await expect(deskThere).toHaveAttribute("data-machine-state", "trusted");
  // Trusted is not allowed: each screen says that no work of the other runs here yet, and what to say to change it.
  await expect(deskThere.locator('[data-machine-works="no"]')).toContainText("“Cho Desk chạy việc trong thư mục");

  // A phone's width fits it.
  await there.page.setViewportSize({ width: 390, height: 844 });
  expect(await there.section.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
  await there.section.screenshot({ path: join(EVIDENCE, "paired-machines-narrow.png"), animations: "disabled" });

  // Used once: the same code says so when it is tried again.
  await there.section.locator("[data-machine-join-code]").fill(code);
  await there.section.locator("[data-machine-join]").click();
  await expect(outcome(there.section)).toHaveAttribute("data-machines-outcome", "failed");

  await studioHere.locator("[data-machine-end]").click();
  await expect(studioHere).toHaveCount(0);
  await expect(outcome(here.section)).toContainText("Studio");
});
