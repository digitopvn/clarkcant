import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";

import { modelName, test } from "./layout-journeys.ts";

/**
 * The empty state.
 *
 * Two claims are worth a browser for. The first is that the four chips are really there and say
 * whether they need a model — a chip that quietly does nothing is worse than a missing one, because
 * the user concludes the app is broken rather than that something is not configured. The second is
 * that pressing one actually sends a message and the empty state goes away; a chip that fills the
 * composer and stops would look identical in a screenshot.
 */

const EVIDENCE = join(process.cwd(), "plans", "reports", "evidence");
const DATA_DIR = join(process.cwd(), ".data", "e2e");

const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error(
    "CC_E2E_NODE_PORT is not set, so this suite does not know which node it is testing; run it through playwright.config.ts",
  );
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

function token(): string {
  const path = join(DATA_DIR, "identity.json");
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (cause) {
    throw new Error(`the node did not write its identity to ${path}`, { cause });
  }
  const parsed = JSON.parse(raw) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") {
    throw new Error(`no local token in ${path}`);
  }
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  // The node's own suggestions are pinned to empty, so the four written chips are the ones on screen.
  //
  // This suite is about those four chips and what they promise. Once the node can offer suggestions drawn from
  // what a person was actually doing, which chips appear depends on what happens to be in .data/e2e - so a test
  // asserting four would be asserting the database. The dynamic list has its own journey.
  await page.route("**/suggestions?language=*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }),
  );
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

test("the empty state offers four chips and says which need a model", async ({ page }) => {
  await openApp(page);

  const chips = page.locator("[data-suggestion]");
  await expect(chips).toHaveCount(4);

  // Every chip states whether it needs a model. The detail is visible text, not a tooltip, because
  // the question it answers is asked before the click rather than after. Read from the inner span:
  // the attribute sits on the button, so its text content includes the label as well.
  const details = await page.locator(".cc-chip-detail").allTextContents();
  expect(details).toHaveLength(4);
  for (const detail of details) {
    expect(["chạy trên dữ liệu mẫu", "cần model"]).toContain(detail);
  }
  // Exactly one chip needs a model; if they all did, the three scripted ones would be lying about
  // working on this node, and if none did the fourth would be lying about needing a provider.
  expect(details.filter((detail) => detail === "cần model")).toHaveLength(1);
});

test("a chip sends a real message and the empty state goes away", async ({ page }) => {
  await openApp(page);
  await expect(page.locator(".cc-empty")).toBeVisible();

  // The first chip reaches a scripted recipe, so this holds without a provider account.
  await page.locator("[data-suggestion='cho tui xem biểu đồ']").click();

  // Gone, not merely scrolled past: the timeline replaced it.
  await expect(page.locator(".cc-empty")).toHaveCount(0);
  await expect(page.locator(".cc-timeline")).toBeVisible({ timeout: 20_000 });

  // And the node answered rather than the client rendering an optimistic echo.
  await expect(page.locator("text=dữ liệu mẫu").first()).toBeVisible({ timeout: 20_000 });
});

test.describe("the first run", () => {
  // The state every other spec starts with, cleared here: this screen exists for somebody who has not seen it, and a
  // suite that marked everybody as already onboarded would never look at it at all.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("shows the name, the tagline and one way in, and does not come back", async ({ page }) => {
    // Its own navigation rather than the shared helper: that one waits for the connection status in the header, and this
    // screen deliberately has no header - which is exactly what made the first version of this test fail, and the
    // failure looked like the screen not rendering.
    //
    // The node's answer is stubbed, and it has to be: this suite's node is a fixture with no provider and no key, so on
    // its real answer the client correctly walks the steps instead of going straight in, and the claim this test makes -
    // that the screen is dismissed and stays dismissed - is about the ready path. The steps path has its own test below,
    // which stubs the opposite answer.
    await page.route("**/readiness", (route) => route.fulfill({ json: { model: true, credentials: ["typesafe"] } }));
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);

    await expect(page.locator("[data-onboarding='true']")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("[data-onboarding='true'] h1")).toHaveText("ClarkCant");
    // The sentence says what to do rather than what the product is: the first screen is the one place a person
    // has nothing to go on. It asks for one thing and names no way of saying it, so it is true without a microphone too.
    await expect(page.locator("[data-onboarding='true'] p")).toContainText("Cho Clark biết một việc bạn muốn làm xong");
    // Nothing is asked for before anything has been tried. The wizard this replaced asked for a provider, a model
    // and a key here, which is where a real key ends up in a screenshot.
    await expect(page.locator("[data-onboarding-key-input='true']")).toHaveCount(0);
    await expect(page.locator("[data-onboarding-step='provider']")).toHaveCount(0);

    // A node whose environment already answers goes straight in. The provider, the model and the key were configured
    // before the browser opened, and asking again would be asking somebody to retype a key this machine already holds.
    await page.locator("[data-onboarding-start='true']").click();
    await expect(page.locator("[data-onboarding='true']")).toHaveCount(0);

    // And it stays gone: a screen somebody has dismissed is dismissed, not shown again on the next load.
    await page.reload();
    await expect(page.locator("[data-onboarding='true']")).toHaveCount(0);
  });
});

test.describe("the first run on a node that has been told nothing", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("asks for nothing it does not need, and offers setup where the answer is used", async ({ page }) => {
    /*
     * The node is told it has no model, which is the state a fresh install is most likely to be in. The old
     * wizard dead-ended exactly here: it offered a provider step against an empty catalogue and a key form
     * nobody had a reason to fill in.
     *
     * What must happen now: the entry screen still gets out of the way in one press, no credential is asked
     * for, and the conversation says what is missing with the control that fixes it.
     */
    await page.route("**/readiness", (route) => route.fulfill({ json: { model: false, credentials: [] } }));
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    await expect(page.locator("[data-onboarding='true']")).toBeVisible({ timeout: 20_000 });

    // One press, and no credential was needed to reach the conversation.
    await page.locator("[data-onboarding-start='true']").click();
    await expect(page.locator("[data-onboarding='true']")).toHaveCount(0);
    await expect(page.locator("[data-settings-key-input], [data-onboarding-key-input='true']")).toHaveCount(0);

    // The gap, said where it matters, with a way out of it rather than a notice.
    const card = page.locator("[data-needs-model='true']");
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card).toContainText("chưa có model");
    // In the person's words: the machinery behind the gap (node, recipe, capability, provider) is not the point.
    await expect(card).not.toContainText(/\b(?:Node|recipe|capability|provider)\b/);
    // Said once: the footnote that warns a chip may fail without a model would only repeat the card above it.
    await expect(page.locator(".cc-empty > p.cc-freshness")).toHaveCount(0);

    // And the control leads to the place that fixes it, which is what makes this a setup step rather than a
    // dead end. The card closes with the panel it opened, because the panel is the fix.
    await page.locator("[data-open-model-settings='true']").click();
    await expect(page.locator("#cc-tab-ai")).toHaveAttribute("aria-selected", "true", { timeout: 20_000 });
  });

  test("the start screen stops saying a model is missing once Settings closes with one chosen", async ({ page }) => {
    let model = false;
    await page.route("**/readiness", (route) => route.fulfill({ json: { model, credentials: [] } }));
    await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    const card = page.locator("[data-needs-model='true']");
    await expect(card).toBeVisible({ timeout: 20_000 });
    // A label naming the model in use would contradict the card right above it.
    await expect(modelName(page)).toHaveCount(0);

    await card.locator("[data-open-model-settings='true']").click();
    await expect(page.locator("#cc-tab-ai")).toBeVisible();
    model = true;
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(modelName(page)).toBeVisible();
  });

  test.describe("on a phone held sideways", () => {
    // The stage's start screen is what the person meets first, before any chat is opened.
    test.use({ stageChat: "closed", hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } });

    for (const size of [{ width: 844, height: 390 }, { width: 667, height: 375 }]) {
      test(`the card that says a model is missing is in view on load at ${size.width}x${size.height}`, async ({ page }) => {
        await page.setViewportSize(size);
        await page.route("**/readiness", (route) => route.fulfill({ json: { model: false, credentials: [] } }));
        await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
        await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
        const card = page.locator("[data-needs-model='true']");
        await expect(card.locator(".cc-setting-label")).toBeInViewport({ ratio: 1, timeout: 20_000 });
        await expect(card.locator("[data-open-model-settings='true']")).toBeInViewport({ ratio: 1 });
      });
    }
  });

  test.describe("under a finger", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 820, height: 1180 } });

    test("the way to Settings keeps its words in the middle of the button", async ({ page }) => {
      await page.route("**/readiness", (route) => route.fulfill({ json: { model: false, credentials: [] } }));
      await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
      await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
      const button = page.locator(".cc-setup-card > .cc-chip").first();
      await expect(button).toBeVisible({ timeout: 20_000 });
      const off = await button.evaluate((element) => {
        const words = document.createRange();
        words.selectNodeContents(element);
        const [text, box] = [words.getBoundingClientRect(), element.getBoundingClientRect()];
        return Math.abs((text.top + text.bottom) / 2 - (box.top + box.bottom) / 2);
      });
      expect(off).toBeLessThanOrEqual(2);
    });
  });

  test("a message sent with no model is answered with the control that adds one", async ({ page }) => {
    await page.route("**/readiness", (route) => route.fulfill({ json: { model: false, credentials: [] } }));
    // The reply a node with no model writes, in place of this node's scripted answer.
    const parked = {
      type: "system-card", owner: "host", cardId: "card_nomodel", subject: "capability", status: "blocked",
      title: "Chưa có model để trả lời", detail: "Thêm một model trong Cài đặt → AI & Định tuyến rồi gửi lại.",
      fields: [{ label: "Task", value: "task_muuej1j4c11811c" }], cancellable: true, updatedAt: "2026-01-01T00:00:00.000Z",
    };
    await page.route(/\/conversations\/[^/]+\/timeline/, async (route) => {
      const response = await route.fetch();
      const body = await response.json() as { messages: { role: string; blocks: unknown[] }[] };
      await route.fulfill({ response, json: { ...body, messages: body.messages.map((message) => message.role === "assistant" ? { ...message, blocks: [parked] } : message) } });
    });
    await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    await page.locator("[data-composer]").fill("kể cho mình nghe một chuyện");
    await page.keyboard.press("Enter");
    const card = page.locator("[data-host-card='system'][data-subject='capability']").last();
    await expect(card).toBeVisible({ timeout: 20_000 });
    await card.locator("[data-open-model-settings='true']").click();
    await expect(page.locator("#cc-tab-ai")).toHaveAttribute("aria-selected", "true");
  });

  test("a reload after the first run does not ask again", async ({ page }) => {
    // Resume after reload: a screen somebody has dismissed stays dismissed, and the answer they gave is not
    // asked for twice.
    await page.route("**/readiness", (route) => route.fulfill({ json: { model: false, credentials: [] } }));
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    await expect(page.locator("[data-onboarding='true']")).toBeVisible({ timeout: 20_000 });
    await page.locator("[data-onboarding-start='true']").click();
    await expect(page.locator("[data-onboarding='true']")).toHaveCount(0);

    await page.reload();
    await expect(page.locator("[data-onboarding='true']")).toHaveCount(0);

    /*
     * And the conversation is what comes back, not the entry screen. Asserted by the composer rather than by
     * `data-view="conversation"`: the shell opens on its hero and only reports `conversation` once a message has
     * been sent, so the start screen of an empty conversation is still `hero` and asserting otherwise would be
     * asserting something the interface does not promise.
     */
    await expect(page.locator("textarea[aria-label='Nhập tin nhắn']")).toBeVisible({ timeout: 20_000 });
    await expect(page.locator("[data-needs-model='true']")).toBeVisible({ timeout: 20_000 });
  });
});

test.describe("the language of a screen nobody has set up yet", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  const languageIs = (page: Page, value: string, isDefault: boolean) =>
    page.route("**/preferences", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const body = await response.json() as { preferences: { key: string }[] };
      return route.fulfill({ response, json: { preferences: body.preferences.map((entry) => entry.key === "experience.language" ? { ...entry, value, isDefault } : entry) } });
    });

  test("a second screen opens in the language the person chose on the first, and keeps one picked on it", async ({ page }) => {
    await languageIs(page, "en", false);
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    await expect(page.locator("[data-onboarding-start='true']")).toHaveText("Get started", { timeout: 20_000 });
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    // Known from the last visit, so the page does not open in the other language first.
    await page.route("**/preferences", (route) => route.abort());
    await page.reload();
    await expect(page.locator("[data-onboarding-start='true']")).toHaveText("Get started");

    await page.unroute("**/preferences");
    await languageIs(page, "en", false);
    await page.evaluate(() => localStorage.setItem("cc.locale", "vi"));
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "vi");
    await expect(page.locator("[data-onboarding-start='true']")).toHaveText("Bắt đầu");
  });

  test("the first screen can be read in the other language, and the node is told", async ({ page }) => {
    await languageIs(page, "vi", true);
    const told: unknown[] = [];
    await page.route("**/preferences/experience.language", async (route) => {
      told.push(route.request().postDataJSON());
      await route.fulfill({ json: { preference: { key: "experience.language", value: "en", isDefault: false } } });
    });
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    await page.getByRole("button", { name: "English", exact: true }).click({ timeout: 20_000 });
    await expect(page.locator("[data-onboarding-start='true']")).toHaveText("Get started");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect.poll(() => told).toEqual([{ value: "en" }]);
    await expect(page.getByRole("button", { name: "Tiếng Việt", exact: true })).toBeVisible();
    await page.reload();
    await expect(page.locator("[data-onboarding-start='true']")).toHaveText("Get started");
    expect(told).toHaveLength(1);
  });

  test("a page with no way in yet offers the other language as well", async ({ page }) => {
    await page.goto(`/?gateway=${encodeURIComponent(GATEWAY)}`);
    await page.locator("[data-onboarding-start='true']").click({ timeout: 20_000 });
    await expect(page.locator("[data-needs-token='true']")).toBeVisible();
    await page.locator("[data-language-switch='en']").click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
});

test.describe("the first run carries the orb", () => {
  // The same cleared state the other first-run tests use, for the same reason: without it this test opens the app
  // and then reports that the first-run screen has no orb, which is true and tells you nothing.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the first run carries the same orb, drawn into the space it reserves", async ({ page }) => {
    mkdirSync(EVIDENCE, { recursive: true });
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);

    const canvas = page.locator("[data-onboarding='true'] canvas").first();
    await expect(canvas).toBeVisible({ timeout: 20_000 });

    // Measured rather than assumed. The canvas is drawn far larger than the box it sits in - 960 across in a 720px
    // stage - so being in the markup says nothing about being where somebody can see it, and that gap is exactly what
    // hid an off-centre orb until it was measured.
    await page.screenshot({ path: join(EVIDENCE, "first-run.png") });

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const anchor = document.querySelector("[data-onboarding='true'] .cc-hero-orb") as HTMLElement | null;
            const drawn = document.querySelector("[data-onboarding='true'] canvas") as HTMLElement | null;
            if (anchor === null || drawn === null) return 999;
            const box = anchor.getBoundingClientRect();
            const orb = drawn.getBoundingClientRect();
            return Math.max(
              Math.abs(box.left + box.width / 2 - (orb.left + orb.width / 2)),
              Math.abs(box.top + box.height / 2 - (orb.top + orb.height / 2)),
            );
          }),
        { timeout: 20_000 },
      )
      .toBeLessThan(4);
  });
});

test.describe("the first run is not covered by its own orb", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("what is on top at the point somebody aims at is the control, not the orb", async ({ page }) => {
    await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
    await expect(page.locator("[data-onboarding='true'] canvas").first()).toBeVisible({ timeout: 20_000 });

    // Measured at the point a person aims at rather than read off the markup. The orb is positioned and the first-run
    // content is not, and a positioned box paints above a static one whatever the order in the document - which is how
    // an orb drawn as a backdrop ended up over the name and the button.
    const covering = await page.evaluate(() => {
      const wanted = ["h1", "p", "[data-onboarding-start='true']"];
      const covered: string[] = [];
      for (const selector of wanted) {
        const node = document.querySelector(selector);
        if (!(node instanceof HTMLElement)) continue;
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        // The canvas is the orb. Anything else being on top would be a different kind of wrong.
        if (hit === null || hit.tagName.toLowerCase() === "canvas") covered.push(selector);
      }
      return covered.join(",");
    });
    // The heading and the paragraph matter as much as the button: they were behind the ball, which is what "the orb is
    // covering the interface" means when nothing is actually unclickable.
    expect(covering).toBe("");
  });
});

