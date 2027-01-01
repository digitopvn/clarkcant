import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { STAGE_RUN, test } from "./layout-journeys.ts";

import { SETTINGS_TABS } from "@clarkcant/contracts";

/**
 * Appearance and the settings modal.
 *
 * These are the two claims in this repository that are easy to believe and hard to verify by
 * reading code: that a theme choice is actually applied to the surface and survives a reload, and
 * that settings is a modal with distinct tabs rather than four labels over one panel. Both are
 * checked in a browser because both are about what the user sees.
 *
 * The reload assertion is the one that matters most. Storage that is written but never read back
 * looks correct in a screenshot taken before the reload.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string") throw new Error("no local token");
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

/** The theme actually applied to the document, which is always a resolved dark or light. */
const appliedTheme = (page: Page): Promise<string | null> =>
  page.evaluate(() => document.documentElement.getAttribute("data-cc-theme"));

test("a theme choice changes the surface, follows the system, and survives a reload", async ({ page }) => {
  mkdirSync(EVIDENCE, { recursive: true });

  // The default choice is `system`, so the starting theme is the operating system's — pinned here
  // so the first assertion is about the app rather than about whatever the runner emulates.
  await page.emulateMedia({ colorScheme: "dark" });
  await openApp(page);
  expect(await appliedTheme(page)).toBe("dark");

  await page.locator('[data-settings="true"]').click();
  await page.locator('[data-theme-choice="light"]').click();

  // The surface really changed, not just the control's own selected state.
  await expect.poll(() => appliedTheme(page)).toBe("light");
  await page.screenshot({ path: join(EVIDENCE, "theme-01-light.png"), fullPage: true });

  // `system` is stored as a preference and resolved through the OS, so the document never carries
  // a third value: an attribute of "system" would match no rule and leave every token undefined.
  await page.locator('[data-theme-choice="system"]').click();
  await page.emulateMedia({ colorScheme: "light" });
  await expect.poll(() => appliedTheme(page)).toBe("light");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => appliedTheme(page)).toBe("dark");
  await page.screenshot({ path: join(EVIDENCE, "theme-02-system-dark.png"), fullPage: true });

  // Back to an explicit choice, then reload: the choice has to be read back from storage.
  await page.locator('[data-theme-choice="light"]').click();
  await expect.poll(() => appliedTheme(page)).toBe("light");
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => appliedTheme(page)).toBe("light");
  await page.screenshot({ path: join(EVIDENCE, "theme-03-light-after-reload.png"), fullPage: true });
});

test("settings is a modal whose tabs each show their own content, and Escape returns focus to the gear", async ({ page }) => {
  mkdirSync(EVIDENCE, { recursive: true });
  await openApp(page);

  const gear = page.locator('[data-settings="true"]');
  await gear.click();

  const dialog = page.locator('[data-modal="true"]');
  await expect(dialog).toBeVisible();
  // The tabs the panel actually has, taken from the contract rather than counted here. This said four and went
  // stale the moment the Memory tab was added - a count that is written into a test is a count that drifts.
  await expect(page.locator('[role="tab"]')).toHaveCount(SETTINGS_TABS.length);

  // Each tab shows its own content. Asserted by comparing what is rendered rather than by checking
  // that a heading exists, since six labels over one shared panel would pass the weaker check.
  const experience = await page.locator("#cc-tabpanel-experience").innerText();
  await page.screenshot({ path: join(EVIDENCE, "settings-01-experience.png"), fullPage: true });

  await page.locator("#cc-tab-extensions").click();
  await expect(page.locator("#cc-tabpanel-extensions")).toBeVisible();
  const extensions = await page.locator("#cc-tabpanel-extensions").innerText();
  expect(extensions).not.toBe(experience);
  expect(extensions.length).toBeGreaterThan(0);
  await page.screenshot({ path: join(EVIDENCE, "settings-02-extensions.png"), fullPage: true });

  // Every tab has content of its own, which is the claim the old comment made and this now checks for all six.
  // A tab that exists but is empty teaches the user that the tabs are decoration.
  for (const tab of ["ai", "control", "devices", "developer"] as const) {
    await page.locator(`#cc-tab-${tab}`).click();
    const panel = page.locator(`#cc-tabpanel-${tab}`);
    await expect(panel).toBeVisible();
    expect((await panel.innerText()).length, `${tab} is empty`).toBeGreaterThan(0);
  }

  // Escape closes, and focus goes back to what opened it rather than to the top of the page.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-settings") ?? null))
    .toBe("true");
});

test("the settings tabs are operable from the keyboard alone", async ({ page }) => {
  await openApp(page);
  await page.locator("[data-settings='true']").click();

  // Focus the selected tab, which is where a keyboard user arrives from the modal's own focus handling. Waiting for
  // it to be visible first is what makes this deterministic: a focus() call taken while the panel is still animating
  // in is dropped, and the element stays unfocused for the whole assertion timeout. Measured in CI, where this test
  // passed on one run and failed on the next for exactly that reason.
  await expect(page.locator("#cc-tab-experience")).toBeVisible();
  await page.locator("#cc-tab-experience").focus();
  await expect(page.locator("#cc-tab-experience")).toBeFocused();

  // Arrows move between tabs, which is what the ARIA tabs pattern requires. Without this, a keyboard user has to
  // press Tab through every tab to get past the strip — and with six tabs that is now six presses, not four.
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#cc-tab-ai")).toBeFocused();
  await expect(page.locator("#cc-tabpanel-ai")).toBeVisible();

  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#cc-tab-control")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#cc-tab-ai")).toBeFocused();

  // End and Home are part of the pattern, and they are what makes a six-tab strip navigable.
  await page.keyboard.press("End");
  await expect(page.locator("#cc-tab-developer")).toBeFocused();
  await page.keyboard.press("Home");
  await expect(page.locator("#cc-tab-experience")).toBeFocused();

  /*
   * Roving tabindex: the whole strip is one stop in the tab order.
   *
   * Asserted because a tablist where every tab is separately tabbable passes the arrow-key check above and is still
   * wrong: the user has to press Tab six times to get from the strip into the panel.
   */
  const tabbable = await page.evaluate(() =>
    [...document.querySelectorAll('[role="tab"]')].filter((tab) => tab.getAttribute("tabindex") === "0").length,
  );
  expect(tabbable).toBe(1);
});

test("on a phone an arrow stands at each end of the settings tabs that has more, and a press on it brings them in", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openApp(page);
  await page.locator("[data-settings='true']").click();
  const strip = page.locator("[role='dialog'] .cc-tabs");
  await expect(strip).toBeVisible();
  const before = strip.locator("[data-towards='start']");
  const after = strip.locator("[data-towards='end']");

  // At rest the first tab sits where the rest of the panel begins, and only the end says there is more.
  expect((await page.locator("#cc-tab-experience").boundingBox())!.x).toBe((await page.locator("#cc-tabpanel-experience").boundingBox())!.x);
  await expect(after).toBeVisible();
  await expect(before).toBeHidden();
  // Pressed until there is nothing more: the last tab is whole, and it is the other way round.
  for (let press = 0; press < 6 && (await after.isVisible()); press += 1) {
    const from = await strip.evaluate((row) => row.scrollLeft);
    await after.click();
    await expect.poll(() => strip.evaluate((row) => row.scrollLeft)).toBeGreaterThan(from);
    await page.waitForTimeout(500);
  }
  await expect(after).toBeHidden();
  await expect(before).toBeVisible();
  await expect(page.locator("#cc-tab-developer")).toBeInViewport({ ratio: 1 });

  // A tab chosen from the keyboard stops clear of both arrows.
  await page.locator("#cc-tab-experience").focus();
  for (let index = 1; index < 5; index += 1) await page.keyboard.press("ArrowRight");
  const [chosen, start, end] = await Promise.all([strip.locator("[data-selected='true']").boundingBox(), before.boundingBox(), after.boundingBox()]);
  expect(chosen!.x).toBeGreaterThanOrEqual(start!.x + start!.width - 1);
  expect(chosen!.x + chosen!.width).toBeLessThanOrEqual(end!.x + 1);

  await page.locator("[role='dialog'] .cc-modal-body").evaluate((body) => body.scrollTo({ top: 260 }));
  for (const theme of ["dark", "light"]) {
    await page.evaluate((shown) => { document.documentElement.dataset.ccTheme = shown; }, theme);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(EVIDENCE, `settings-tabs-phone-${theme}.png`) });
  }
  // The row keeps its ground to its very ends: what is scrolled beneath it does not show through.
  expect(await strip.evaluate((row) => getComputedStyle(row).maskImage)).toBe("none");
  // The arrows are for the eye and the finger. The keyboard has the arrow keys, so Tab does not stop at them.
  expect(await strip.locator(".cc-row-more").evaluateAll((all) => all.every((one) => one.tabIndex < 0 && one.getAttribute("aria-hidden") === "true"))).toBe(true);
});
test("on a phone Settings takes the whole screen instead of cutting through the header behind it", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openApp(page);
  await page.locator("[data-settings='true']").click();
  const dialog = page.locator("[role='dialog']:has(.cc-tabs)");
  await expect(dialog).toBeVisible();
  await page.waitForFunction(() =>
    (document.querySelector("[role='dialog']")?.getAnimations() ?? []).every((animation) => animation.playState === "finished"),
  );
  const box = await dialog.boundingBox();
  expect(Math.round(box!.x)).toBe(0);
  expect(Math.round(box!.y)).toBe(0);
  expect(Math.round(box!.width)).toBe(375);
  expect(Math.round(box!.height)).toBe(812);
  // Done stays on screen at the bottom, so leaving never needs a scroll.
  const done = await dialog.locator(".cc-modal-done").boundingBox();
  expect(done!.y + done!.height).toBeLessThanOrEqual(812);
});
// The start screen of the stage is the stage itself, so the chat drawer stays shut for it.
test.describe("the start screen", () => {
  test.use({ stageChat: "closed" });

  test("the start screen is one composition: everything above the composer, and the composer right under it", async ({ page }) => {
    for (const [width, height] of [[1280, 720], [1280, 820], [768, 1024], [375, 812]] as const) {
      await page.setViewportSize({ width, height });
      await openApp(page);
      // This node has no model, so the setup card is the extra block the start screen has to make room for.
      await expect(page.locator("[data-needs-model='true']")).toBeVisible();
      const box = await page.evaluate(() => {
        const empty = document.querySelector(".cc-empty");
        const scroll = document.querySelector(".cc-scroll");
        const composer = document.querySelector(".cc-composer-wrap")?.getBoundingClientRect();
        const words = [...(empty?.children ?? [])].map((child) => child.getBoundingClientRect()).find((rect) => rect.height > 0);
        return {
          orbBottom: document.querySelector(".cc-onstage-orb")?.getBoundingClientRect().bottom ?? Infinity,
          firstTop: words?.top ?? 0,
          lastBottom: empty?.lastElementChild?.getBoundingClientRect().bottom ?? Infinity,
          scrollBottom: scroll?.getBoundingClientRect().bottom ?? 0,
          composerTop: composer?.top ?? Infinity,
          composerBottom: composer?.bottom ?? 0,
        };
      });
      expect(box.lastBottom).toBeLessThanOrEqual(box.scrollBottom);
      if (STAGE_RUN) {
        // The stage stands its command bar at the foot of the window, with the Orb over the words.
        expect(box.composerBottom).toBeGreaterThan(height - 24);
        expect(box.composerBottom).toBeLessThanOrEqual(height);
        expect(box.lastBottom).toBeLessThanOrEqual(box.composerTop);
        expect(box.orbBottom).toBeLessThanOrEqual(box.firstTop);
      } else {
        // Under the chips, not at the foot of a tall window with a screen of nothing between them.
        expect(box.composerTop - box.lastBottom).toBeLessThan(64);
      }
    }
  });
  test("on a phone the start screen's suggestions take two even rows and the orb fits the page", async ({ page }) => {
    for (const model of [false, true]) {
      // Both start screens: with the setup card, and with a model, when nothing hedges about a missing one.
      await page.route("**/readiness", (route) => route.fulfill({ json: { model, credentials: [] } }));
      // The written chips, not what the node offers: an earlier spec's session would otherwise come back as a resume chip.
      await page.route("**/suggestions?language=*", (route) => route.fulfill({ json: { items: [] } }));
      await page.setViewportSize({ width: 375, height: 812 });
      await openApp(page);
      await expect(page.locator("[data-needs-model='true']")).toHaveCount(model ? 0 : 1);
      await expect(page.locator("[data-suggestion-static='true'] > .cc-chip")).toHaveCount(4);
      // Measured once the chips have finished arriving: each one rises into place on its own delay.
      await page.waitForFunction(() =>
        [...document.querySelectorAll("[data-suggestion-static='true'] > .cc-chip")].every((chip) =>
          chip.getAnimations().every((animation) => animation.playState === "finished"),
        ),
      );
      const layout = await page.evaluate((orbAnchor) => {
        const chips = [...document.querySelectorAll("[data-suggestion-static='true'] > .cc-chip")].map((chip) => chip.getBoundingClientRect());
        const scroll = document.querySelector(".cc-scroll") as HTMLElement;
        return {
          tops: [...new Set(chips.map((box) => Math.round(box.top)))].length,
          widths: [...new Set(chips.map((box) => Math.round(box.width)))].length,
          tallest: Math.max(...chips.map((box) => box.height)),
          orb: document.querySelector(orbAnchor)?.getBoundingClientRect().width ?? Infinity,
          spills: scroll.scrollHeight - scroll.clientHeight,
        };
      }, STAGE_RUN ? ".cc-onstage-orb" : ".cc-hero-orb");
      expect(layout.tops).toBe(2);
      expect(layout.widths).toBe(1);
      // One line of label and one of note: a third line means the pill's ends squeezed the words.
      expect(layout.tallest).toBeLessThan(64);
      expect(layout.orb).toBeGreaterThan(0);
      expect(layout.orb).toBeLessThanOrEqual(375 - 32);
      expect(layout.spills).toBeLessThanOrEqual(1);
      await expect(page.locator(".cc-empty > p.cc-freshness")).toHaveCount(0);
      await page.unroute("**/readiness");
      await page.unroute("**/suggestions?language=*");
    }
  });
});
test("on a narrow window the transcript starts at the composer's edge, not a gutter inside it", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await openApp(page);
  await page.locator("[data-composer]").fill("xem diff");
  await page.locator("[data-send]").click();
  const reply = page.locator("[data-role='assistant']").last();
  await expect(reply.locator("[data-host-card]")).toBeVisible({ timeout: 20_000 });
  const row = await reply.boundingBox();
  const composer = await page.locator(".cc-composer").boundingBox();
  // A scrollbar gutter reserved on both edges used to add 15px on each side of the timeline's own inset. A few pixels
  // are the composer's ring and the row's arrival, not a gutter.
  expect(Math.abs((row?.x ?? 0) - (composer?.x ?? 100))).toBeLessThanOrEqual(4);
});
test.describe("the start screen's orb", () => {
  test.use({ stageChat: "closed" });

  test("the orb is centred on the screen it is drawn over", async ({ page }) => {
    // This is a measurement, not a style assertion: the orb's position is computed from the box it
    // belongs to, and the canvas inside that box is larger than it, so "the rule is present" would not
    // have caught the canvas overflowing to the right and drawing the ball 24 pixels off centre.
    // Each layout draws the Orb its own way: the box it belongs to, and the canvas inside that box.
    const [anchorSelector, canvasSelector] = STAGE_RUN ? [".cc-onstage-orb", ".cc-onstage-orb canvas"] : [".cc-hero-orb", ".cc-stage-orb canvas"];
    await openApp(page);
    await page.waitForSelector(canvasSelector);

    // Polled rather than read once: the placement is re-measured while the layout settles over the first
    // second, so the question this asserts is whether the orb ends up centred, not whether it was centred
    // in the frame the canvas first appeared in.
    await expect
      .poll(
        async () => {
          const boxes = await page.evaluate(([anchor, canvas]) => {
            const centreOf = (selector: string): { x: number; middle: number } | null => {
              const node = document.querySelector(selector);
              if (node === null) return null;
              const rect = node.getBoundingClientRect();
              return { x: rect.left + rect.width / 2, middle: rect.top + rect.height / 2 };
            };
            return { anchor: centreOf(anchor), canvas: centreOf(canvas), middle: window.innerWidth / 2 };
          }, [anchorSelector, canvasSelector] as const);
          if (boxes.anchor === null || boxes.canvas === null) return Number.POSITIVE_INFINITY;
          // The stage's Orb is also the centre of the window.
          const offCentre = STAGE_RUN ? Math.abs(boxes.anchor.x - boxes.middle) : 0;
          return Math.max(offCentre, Math.abs(boxes.canvas.x - boxes.anchor.x), Math.abs(boxes.canvas.middle - boxes.anchor.middle));
        },
        { message: "the drawn canvas should come to rest on the space reserved for it", timeout: 10_000 },
      )
      .toBeLessThanOrEqual(1);
  });
});

test("the header is a gradient rather than a bar above the page", async ({ page }) => {
  // Measured rather than assumed: a bar and a fading header look similar in a screenshot and differ in
  // exactly these two properties, which is what someone complained about.
  await openApp(page);
  const header = await page.evaluate(() => {
    const node = document.querySelector(".cc-header");
    if (node === null) return null;
    const style = getComputedStyle(node);
    return { borderBottom: style.borderBottomWidth, background: style.backgroundImage };
  });

  expect(header).not.toBeNull();
  expect(header?.borderBottom).toBe("0px");
  expect(header?.background).toContain("linear-gradient");
});

test("the extensions tab lists the node's own tools and no engine built-ins", async ({ page }) => {
  // The list is the node's own, published by the same call that hands the tools to the model. An empty list here would
  // mean the publishing is missing rather than that this node can do nothing.
  await openApp(page);
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-extensions").click();

  // The tab lists what the node actually published - its tools, or a line saying it registered none. Asserting tool
  // names would tie this test to how a fixture node is configured; apps/runtime/test/tool-catalogue.spec.ts covers
  // the registration. The answering engine's own file and shell tools are turned off, so there is one list.
  await expect(page.getByRole("heading", { name: "Của Clark" })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "Của bộ máy trả lời (Pi)", exact: true })).toHaveCount(0);
  await expect(page.locator("[data-tool-list='agent']")).toHaveCount(0);

  await page.screenshot({ path: join(EVIDENCE, "tools-tab.png") });
});

test("the settings panel lists what this node can run, or says plainly that it can run nothing", async ({ page }) => {
  await openApp(page);
  await page.locator("[data-settings='true']").click();

  // Provider and model live together under AI & Routing now, because choosing one means choosing the other.
  await page.locator("#cc-tab-ai").click();
  const section = page.locator("[data-providers='true']");
  await expect(section).toBeVisible();

  // Either pi on this machine offers providers and they are listed, or the node reports none and says so in words.
  // An empty section that explains nothing is the one dishonest outcome, so the two acceptable states are both
  // named here rather than one of them being assumed.
  // Two fields somebody types into rather than hundreds of rows to scroll: this machine's catalogue runs past what any
  // list on a screen could hold, so what is asserted is that a searchable pair is offered, or that the node says plainly
  // that it has none.
  await expect(section.locator("[data-search-select='provider'], [data-providers='none']").first()).toBeVisible({
    timeout: 20_000,
  });

  const provider = page.locator("[data-search-input='provider']");
  if ((await provider.count()) > 0) {
    // Clicking opens a list of what this node can run, and typing narrows it. Asserted by behaviour rather than by the
    // markup, because the point of this field over the one it replaced is what happens when somebody uses it.
    await provider.click();
    const options = page.locator("[data-search-option]");
    await expect(options.first()).toBeVisible({ timeout: 20_000 });
    const total = await options.count();

    await provider.fill("zzzz-no-such-provider");
    await expect(page.locator("[data-search-empty='provider']")).toBeVisible();
    await provider.fill("");
    await expect(options).toHaveCount(total);
  }
});

test("every key in settings can be taken back again, which is how a provider is logged out of", async ({ page }) => {
  await openApp(page);
  await page.locator("[data-settings='true']").click();

  // Both keys live in the one Credentials section on AI & Routing now (DESIGN.md 11.6, review U5), rather than
  // scattered one per domain tab. A logout for one and not the other is the kind of half-wired surface that
  // looks finished, so both are asserted from the one place a person would actually go looking.
  await page.locator("#cc-tab-ai").click();
  const section = page.locator("[data-credentials-section='true']");
  await expect(section).toBeVisible();
  await expect(section.locator("[data-credential-row='gemini']")).toBeVisible();
  await expect(section.locator("[data-credential-remove='gemini']")).toBeVisible();
  await expect(section.locator("[data-credential-row='typesafe']")).toBeVisible();
  await expect(section.locator("[data-credential-remove='typesafe']")).toBeVisible();

  // Devices & Voice no longer embeds its own Gemini form; it points at the section above instead of
  // duplicating it.
  await page.locator("#cc-tab-devices").click();
  await expect(page.locator("[data-devices-credentials-link='gemini']")).toBeVisible();
  await expect(page.locator("[data-settings-key-form='gemini']")).toHaveCount(0);
});

test("the model in use is what the fields show before anybody types", async ({ page }) => {
  await openApp(page);
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-ai").click();

  const model = page.locator("[data-search-input='model']");
  const absent = page.locator("[data-model='none']");
  // The same two acceptable states the sibling test above accepts, and for the same reason: this fixture node reports
  // no model, and one shared node cannot both offer a catalogue and say it has none. Requiring the field contradicted
  // that sibling. What is claimed here is that the panel tells the truth about the model in use before anybody types -
  // either by offering it in a field, or by saying plainly that there is none.
  await expect(page.locator("[data-search-input='model'], [data-model='none']").first()).toBeVisible({
    timeout: 20_000,
  });
  if ((await model.count()) === 0) {
    await expect(absent).toContainText(/chưa cấu hình model/i);
    return;
  }

  // Nothing is saved: this suite shares one node, so a test that stored a preference would change what every later spec
  // runs. What is asserted is that the pair the node already runs is the pair on screen, and that choosing replaces it.
  const shown = await model.inputValue();
  const current = await page.locator("[data-model='none']").count();
  expect(current > 0 || shown.length > 0).toBe(true);

  await model.click();
  const choices = page.locator("[data-search-option]");
  await expect(choices.first()).toBeVisible({ timeout: 20_000 });
  const picked = await choices.first().getAttribute("data-search-option");
  await choices.first().click();
  expect(await model.inputValue()).toBe(picked);
});

test("the extensions tab says which extensions pi loads on this machine", async ({ page }) => {
  await openApp(page);
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-extensions").click();

  const section = page.locator("[data-pi-extensions='true']");
  await expect(section).toBeVisible();

  // Either pi loads extensions here and they are listed by name and kind, or it loads none and says so in words. What
  // is never shown is a file's contents, which is why this asserts the listing exists rather than inspecting any value.
  await expect(section.locator("[data-pi-extension], [data-pi-extensions='none']").first()).toBeVisible({
    timeout: 20_000,
  });
});

test("pi's own configuration is in the developer tab, behind a disclosure, as lines rather than as a file", async ({
  page,
}) => {
  await openApp(page);
  await page.locator("[data-settings='true']").click();
  /*
   * Developer, not the tab a normal user reads. Raw pi configuration is progressive disclosure: genuinely useful when
   * something is wrong, and noise the rest of the time.
   */
  await page.locator("#cc-tab-developer").click();

  const section = page.locator("[data-pi-settings='true']");
  await expect(section).toBeVisible();

  // Read on request rather than on open: a tab that reads a configuration file every time somebody glances at it is
  // doing work nobody asked for.
  await page.locator("[data-pi-settings-toggle='true']").click();

  // Either the node read a configuration and it is shown as key and value lines, or it read none and says so. What must
  // never appear is a credential: the node redacts by name before this ever leaves it, and the adapter test covers that
  // where the file is actually read.
  await expect(section.locator("[data-pi-setting], [data-pi-settings='none']").first()).toBeVisible({
    timeout: 20_000,
  });
});


test("personal instructions can be written, survive a reload, and are never sent as the user's message", async ({
  page,
}) => {
  /*
   * The control that phase 5 added, checked where it matters.
   *
   * Three claims, and the third is the one a unit test cannot make: the text reaches the system prompt
   * rather than being prefixed onto the user's message. Prefixing is the tempting shortcut, and it would
   * look identical from the settings screen while making the user's own words part of their request.
   *
   * Reset first rather than assuming a fresh node: the suite shares one database across runs, so a run that
   * left this enabled would make the next run's first assertion wrong — which is exactly what happened the
   * first time this test was written.
   */
  await fetch(`${GATEWAY}/preferences/ai.personalInstructions/undo`, {
    method: "POST",
    headers: { authorization: `Bearer ${token()}` },
  }).catch(() => undefined);

  await openApp(page);
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-ai").click();

  const section = page.locator("[data-personal-instructions='true']");
  await expect(section).toBeVisible();

  const field = page.locator("[data-personal-instructions-input='true']");
  // Disabled while the toggle is off, and still visible: turning it off must not look like it discarded
  // what was typed.
  await expect(field).toBeDisabled();

  /*
   * Clicked through the label rather than the input.
   *
   * The checkbox itself is visually hidden on purpose — `position: absolute` at one pixel with zero opacity, so
   * it stays in the tab order and readable by a screen reader while the switch is drawn by its sibling. A real
   * user clicks the switch, so this does too; driving the hidden input instead would be testing a control nobody
   * can reach with a mouse.
   */
  await page.locator("[data-toggle='personal-instructions']").click();
  await expect(page.locator("[data-toggle='personal-instructions'] input")).toBeChecked();
  await expect(field).toBeEnabled();

  const text = "Trả lời ngắn gọn, và dùng TypeScript cho ví dụ code.";
  await field.fill(text);
  // Committed on blur rather than per keystroke, so the write happens when the field is left.
  await field.blur();

  // The node stored it, which is what makes the next turn read it.
  await expect
    .poll(
      async () => {
        const response = await fetch(`${GATEWAY}/preferences`, {
          headers: { authorization: `Bearer ${token()}` },
        });
        const body = (await response.json()) as {
          preferences: { key: string; value: unknown }[];
        };
        const stored = body.preferences.find((entry) => entry.key === "ai.personalInstructions")?.value;
        return JSON.stringify(stored);
      },
      { timeout: 10_000 },
    )
    .toContain("TypeScript");

  // And it comes back after a reload, rather than being a value only this tab knew about.
  await page.reload();
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-ai").click();
  await expect(page.locator("[data-personal-instructions-input='true']")).toHaveValue(text);

  // Reset returns it to the state before any of this, which for a key written once means the default.
  await page.locator("[data-personal-instructions-reset='true']").click();
  await expect
    .poll(
      async () => {
        const response = await fetch(`${GATEWAY}/preferences`, {
          headers: { authorization: `Bearer ${token()}` },
        });
        const body = (await response.json()) as {
          preferences: { key: string; value: unknown; isDefault: boolean }[];
        };
        const entry = body.preferences.find((candidate) => candidate.key === "ai.personalInstructions");
        return entry?.isDefault === true;
      },
      { timeout: 10_000 },
    )
    .toBe(true);
});

test("the voice picker is drawn from what the provider says it can do", async ({ page }) => {
  /*
   * The picker is provider-driven, and this asserts the consequence rather than the markup: either the provider
   * offers voices and a searchable field is there, or it does not and the tab says why in words.
   *
   * What must never appear is a picker filled from a list this application wrote down: that would offer one
   * provider's voices to another, and the failure would arrive as a session that connects and then says nothing.
   * The e2e node runs the fixture provider, which declares two voices and no preview — so both branches below
   * are real states this application can be in, not hypotheticals.
   */
  await openApp(page);
  await page.locator("[data-settings='true']").click();
  await page.locator("#cc-tab-devices").click();

  const section = page.locator("[data-voice-settings='true']");
  await expect(section).toBeVisible();

  // The provider is named, because a voice only means something relative to who is speaking.
  const capabilities = page.locator("[data-voice-capabilities]");
  await expect(capabilities).toBeVisible({ timeout: 20_000 });
  const provider = await capabilities.getAttribute("data-voice-capabilities");
  expect(provider).not.toBeNull();

  // Either a searchable voice field, or the reason there is none — never an empty gap.
  await expect(
    page.locator("[data-search-input='voice'], [data-tone='warn']").first(),
  ).toBeVisible({ timeout: 20_000 });

  // The preview control follows the provider's own answer: enabled only if it says it can preview, and
  // otherwise disabled with the reason beside it rather than hidden or silently inert.
  const preview = page.locator("[data-voice-preview='true']");
  await expect(preview).toBeVisible();
  if (await preview.isDisabled()) {
    await expect(page.locator("[data-voice-preview-blocked='true']")).toBeVisible();
  }
  if (provider === "fixture-live") {
    const picker = section.locator("[data-search-input='voice']");
    // Hold the actual write at the network boundary so rapid input cannot race it.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const writes: string[] = [];
    await page.route("**/preferences/voice.voiceName", async (route) => {
      if (route.request().method() === "PUT") {
        writes.push((route.request().postDataJSON() as { value: string }).value);
        await gate;
      }
      await route.continue();
    });
    const expectSaving = async () => {
      await expect(picker).toHaveAttribute("aria-busy", "true");
      await picker.click();
      await picker.press("ArrowDown");
      await picker.press("Enter");
      await expect(picker).toHaveAttribute("aria-busy", "true");
      await expect(picker).toHaveAttribute("aria-expanded", "false");
      await expect(section.locator("[data-voice-saving]")).toBeVisible();
      await expect(picker).toBeFocused();
      expect(writes).toEqual(["Fixture"]);
    };
    try {
      await picker.click();
      await section.locator("[data-search-option='Fixture']").click();
      await expect.poll(() => writes).toEqual(["Fixture"]);
      await expectSaving();

      // A different preference can finish while Devices is unmounted. Neither event releases the voice write.
      await page.locator("#cc-tab-experience").click();
      const motion = page.locator("[data-segmented='motion']");
      const original = await motion.locator("[aria-pressed='true']").getAttribute("data-segment");
      const other = original === "reduced" ? "system" : "reduced";
      await motion.locator(`[data-segment='${other}']`).click();
      await expect(motion.locator(`[data-segment='${other}']`)).toHaveAttribute("aria-pressed", "true");
      await motion.locator(`[data-segment='${original}']`).click();
      await expect(motion.locator(`[data-segment='${original}']`)).toHaveAttribute("aria-pressed", "true");
      await page.locator("#cc-tab-devices").click();
      await expectSaving();
    } finally {
      release();
    }
    await expect(picker).toHaveValue("Fixture");
    // Picking keeps focus in the field. Another click must still open the choices.
    await picker.click();
    await expect(picker).toHaveAttribute("aria-expanded", "true");
    await picker.fill("Sec");
    await picker.press("Enter");
    await expect(picker).toHaveValue("Second");
    expect(writes).toEqual(["Fixture", "Second"]);
    await page.reload();
    await page.locator("[data-settings='true']").click();
    await page.locator("#cc-tab-devices").click();
    await expect(picker).toHaveValue("Second");
    await expect(preview).toBeDisabled();
  }
});
