import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

/**
 * The stage layout, with the chat closed.
 *
 * The person chooses it (a slash command, Settings or their voice), works on it with the drawer closed, opens and closes
 * the drawer, stops a reply, switches light and dark, and goes back to the classic layout with their history and draft
 * where they left them.
 */

const DATA_DIR = join(process.cwd(), ".data", "e2e");
const NODE_PORT = process.env.CC_E2E_NODE_PORT;
if (NODE_PORT === undefined || NODE_PORT === "") {
  throw new Error("CC_E2E_NODE_PORT is not set; run this through playwright.config.ts");
}
const GATEWAY = `http://127.0.0.1:${NODE_PORT}`;

/** Matched by the model fixture, which answers it with plain text and no card or effect. */
const MESSAGE = "thử audio giả lập";
const FIXTURE_REPLY = "Fixture đã nhận câu bạn nói";

function token(): string {
  const parsed = JSON.parse(readFileSync(join(DATA_DIR, "identity.json"), "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string") throw new Error("no local token");
  return parsed.localToken;
}

async function chooseLayout(request: APIRequestContext, layout: "classic" | "stage"): Promise<void> {
  const response = await request.put(`${GATEWAY}/preferences/experience.shell`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { value: layout },
  });
  expect(response.ok()).toBe(true);
}

async function openApp(page: Page): Promise<void> {
  await page.route("**/suggestions?language=*", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [] }) }),
  );
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

async function say(page: Page, text: string): Promise<void> {
  await page.locator("[data-composer]").fill(text);
  await page.locator("[data-composer]").press("Enter");
}

const shell = (page: Page) => page.locator(".cc-shell");

// The node is shared with every other journey, which runs on the default layout.
test.afterEach(async ({ request }) => {
  await chooseLayout(request, "stage");
});

test("a slash command picks the stage, and a typed request completes with the chat closed", async ({ page, request }) => {
  await chooseLayout(request, "classic");
  await openApp(page);
  await say(page, "/layout stage");
  await expect(shell(page)).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "closed");
  await expect(page.locator("[data-stage-talk]")).toBeVisible();

  await say(page, MESSAGE);
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });

  // Only the current turn is on the stage; the conversation before it is in the drawer.
  await say(page, `${MESSAGE} lần hai`);
  await expect(page.locator('[data-role="user"]')).toHaveCount(1, { timeout: 15_000 });
  await expect(page.locator('[data-role="user"]')).toContainText("lần hai");

  // The choice is the node's, so it is still there after a reload.
  await page.reload();
  await expect(shell(page)).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
});

test("the drawer holds the whole conversation, and closing it gives focus back", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  await say(page, MESSAGE);
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
  await say(page, `${MESSAGE} thêm`);
  await expect(page.locator('[data-role="user"]')).toContainText("thêm", { timeout: 15_000 });
  const toggle = page.locator("[data-stage-chat-toggle]");

  await toggle.click();
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "open");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("[data-composer]")).toBeFocused();
  expect(await page.locator('[data-role="user"]').count()).toBeGreaterThanOrEqual(2);
  // The separate Stop belongs to the command bar; the drawer's composer keeps send and stop in one place.
  await expect(page.locator("[data-stage-stop]")).toHaveCount(0);

  await page.locator("[data-stage-chat-close]").click();
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "closed");
  await expect(toggle).toBeFocused();

  await page.locator("[data-composer]").focus();
  await page.keyboard.press("Control+j");
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "open");
  await page.keyboard.press("Escape");
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "closed");
  await expect(page.locator("[data-composer]")).toBeFocused();

  await toggle.focus();
  await page.keyboard.press("Control+k");
  await expect(page.locator("[data-composer]")).toBeFocused();
});

test("Stop on the command bar stops the reply being written", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  const stop = page.locator("[data-stage-stop]");
  await expect(stop).toBeDisabled();

  await say(page, "viết một câu trả lời thật dài");
  await expect(stop).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator("[data-stage-status]")).toHaveAttribute("data-stage-status", "working");
  await stop.click();
  await expect(stop).toBeDisabled({ timeout: 15_000 });
  await expect(page.locator("[data-stage-status]")).toHaveAttribute("data-stage-status", "idle");
});

test("the header switches light and dark, each with the stage palette", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  const canvas = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--cc-canvas").trim().toUpperCase());

  await expect(page.locator("html")).toHaveAttribute("data-cc-theme", "light");
  await expect.poll(canvas).toBe("#F3F2EE");
  await page.locator("[data-stage-theme]").click();
  await expect(page.locator("html")).toHaveAttribute("data-cc-theme", "dark");
  await expect.poll(canvas).toBe("#07080C");
});

test("going back to classic from Settings keeps the history and the draft", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  await say(page, MESSAGE);
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });
  await say(page, `${MESSAGE} nữa`);
  await expect(page.locator('[data-role="user"]')).toContainText("nữa", { timeout: 15_000 });
  await expect(page.locator("[data-stage-stop]")).toBeDisabled({ timeout: 20_000 });
  await page.locator("[data-composer]").fill("một bản nháp chưa gửi");

  await page.locator("[data-settings]").click();
  await page.locator('[data-segmented="shell"] [data-segment="classic"]').click();
  await expect(shell(page)).not.toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
  await page.keyboard.press("Escape");

  await expect(page.locator("[data-composer]")).toHaveValue("một bản nháp chưa gửi");
  expect(await page.locator('[data-role="user"]').count()).toBeGreaterThanOrEqual(2);
  await expect(page.locator("[data-stage-talk]")).toHaveCount(0);
  // Nothing of the stage's palette stays behind.
  await expect
    .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--cc-canvas").trim().toUpperCase()))
    .toBe("#F7F7F5");
});

test("a spoken command picks the stage", async ({ page, request }) => {
  await chooseLayout(request, "classic");
  await openApp(page);
  await say(page, MESSAGE);
  await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });

  // The words the fixture recognizer hears are set before the microphone opens.
  const response = await request.post(`${GATEWAY}/voice-fixture/words`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { words: "chuyển sang bố cục sân khấu" },
  });
  expect(response.status()).toBe(200);
  await page.locator('[data-voice-open="true"][type="button"]').click();
  await expect(shell(page)).toHaveAttribute("data-experience", "stage", { timeout: 15_000 });
});

/** Composes a table through the production pipeline. */
const REPORT = "báo cáo doanh thu";
const REPORT_TITLE = "Doanh thu theo tỉnh";

test("on a wide window a result is a card beside the Orb, and the open chat points at it", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await chooseLayout(request, "stage");
  await openApp(page);
  await say(page, REPORT);

  const card = page.locator("[data-stage-result]");
  const inTranscript = page.locator(".cc-timeline .cc-card-title", { hasText: REPORT_TITLE });
  await expect(card).toContainText(REPORT_TITLE, { timeout: 20_000 });
  await expect(page.locator("[data-stage-links] path")).toHaveCount(1);
  const orb = (await page.locator(".cc-onstage-orb").boundingBox())!;
  const box = (await card.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(orb.x);
  expect(box.y).toBeLessThan(orb.y + orb.height);
  // The card is drawn once, not also where the transcript would have it.
  await expect(inTranscript).toHaveCount(0);

  await page.locator("[data-stage-chat-toggle]").click();
  const reference = page.locator("[data-stage-ref]");
  await expect(reference).toContainText(REPORT_TITLE);
  await reference.click();
  await expect(card).toBeFocused();
  await page.locator("[data-stage-chat-close]").click();
  await expect(card).toBeVisible();

  // With no room beside the Orb the same card is in the transcript again.
  await page.setViewportSize({ width: 1000, height: 800 });
  await expect(card).toHaveCount(0);
  await expect(inTranscript).toBeVisible();
});

test("a later turn moves a clicked card back to the chat, but not one the keyboard is in", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await chooseLayout(request, "stage");
  await openApp(page);
  const card = page.locator("[data-stage-result]").filter({ hasText: REPORT_TITLE });
  const laterCard = page.locator("[data-stage-result][data-result-type='code-diff-card']");
  /** A turn with a card of its own, sent from elsewhere so that the keyboard and the pointer stay where they are. */
  const turnArrives = async (): Promise<void> => {
    await expect(page.locator("[data-stage-stop]")).toBeDisabled({ timeout: 20_000 });
    const conversation = await page.evaluate(() => window.sessionStorage.getItem("cc_conversation"));
    const sent = await request.post(`${GATEWAY}/conversations/${conversation ?? ""}/messages`, {
      headers: { authorization: `Bearer ${token()}` },
      data: { text: "xem diff" },
    });
    expect(sent.ok()).toBe(true);
    await expect(laterCard).toHaveCount(1, { timeout: 20_000 });
  };

  await say(page, REPORT);
  await card.locator(".cc-card-title").first().click();
  await turnArrives();
  await expect(card).toHaveCount(0);

  await say(page, REPORT);
  await expect(laterCard).toHaveCount(0, { timeout: 20_000 });
  const control = card.locator("[data-table-export]");
  await control.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(control).toBeFocused();
  await turnArrives();
  await expect(control).toBeFocused();

  // Once the keyboard is elsewhere it is an earlier turn's card, and leaves the stage.
  await page.locator("[data-composer]").focus();
  await expect(card).toHaveCount(0);
});

test("the turn's steps are chips, and its cards stay through an approval", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await chooseLayout(request, "stage");
  await openApp(page);

  await say(page, "chạy lệnh thử");
  const card = page.locator("[data-stage-result]");
  await card.getByRole("button", { name: "Duyệt và chạy" }).click({ timeout: 20_000 });
  const step = page.locator("[data-stage-steps] [data-step-status='done']");
  await expect(step).toHaveCount(1, { timeout: 20_000 });
  await expect(step).toContainText(/\d+\s?(ms|giây)/);
  // The node carried the turn on by itself: it is still the turn the person asked for.
  await expect(card).toContainText("đã duyệt");
  await expect(page.locator('[data-role="user"]')).toContainText("chạy lệnh thử");

  await step.click();
  await expect(shell(page)).toHaveAttribute("data-stage-chat", "open");
});

test("the microphone leads the command bar, and the library opens from the header", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  const microphone = (await page.locator('.cc-composer [data-voice-open="true"]').boundingBox())!;
  const field = (await page.locator("[data-composer]").boundingBox())!;
  expect(microphone.x + microphone.width).toBeLessThanOrEqual(field.x);

  const library = page.locator("[data-stage-library]");
  await library.click();
  await expect(page.locator("[data-artifact-library]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-artifact-library]")).toBeHidden();
  await expect(library).toBeFocused();
});

test("talking keeps the stage in view, and the Orb shows listening, speaking and muted", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  // The provider answers once and speaks for a while. Its states reported back to back reach the page together, and a
  // busy page then never draws `speaking`.
  const scripted = await request.post(`${GATEWAY}/voice-fixture/words`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { words: MESSAGE, seconds: 1, speakingMs: 3000 },
  });
  expect(scripted.status()).toBe(200);
  // Speaking passes, so every state the Orb takes is written down as it happens.
  await page.evaluate(() => {
    const seen = new Set<string>();
    Reflect.set(window, "orbStatesSeen", seen);
    new MutationObserver(() => {
      for (const aura of document.querySelectorAll(".cc-onstage-orb [data-orb-aura]")) seen.add(aura.getAttribute("data-orb-aura") ?? "");
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-orb-aura"] });
  });
  await page.locator('.cc-composer [data-voice-open="true"]').click();

  const bar = page.locator('.cc-voice-scrim[data-voice-collapsed="true"]');
  // Another journey's conversation may still hold the voice session; take it over if so.
  const elsewhere = page.getByRole("button", { name: "Nói tiếp ở đây" });
  await expect(bar.or(elsewhere).first()).toBeVisible({ timeout: 15_000 });
  if (await elsewhere.isVisible()) await elsewhere.click();
  await expect(bar).toBeVisible();

  const orb = page.locator(".cc-onstage-orb");
  const aura = orb.locator("[data-orb-aura]");
  await expect.poll(() => page.evaluate(() => [...(Reflect.get(window, "orbStatesSeen") as Set<string>)]), { timeout: 15_000 }).toContain("speaking");
  await expect(aura).toHaveAttribute("data-orb-aura", "listening", { timeout: 15_000 });
  // What says so is drawn outside the glass, which fills the Orb's box: inside it, it would be behind the Orb.
  const width = (element: Element): number => (element as HTMLElement).offsetWidth;
  expect(await aura.locator('[data-orb-aura-ring="0"]').evaluate(width)).toBeGreaterThan(await orb.evaluate(width));
  await page.locator("[data-voice-mute]").click();
  await expect(aura).toHaveAttribute("data-orb-aura", "muted");
  // Greyed, the Orb stays where it was.
  const frame = (await orb.boundingBox())!;
  const drawn = (await orb.locator("canvas").first().boundingBox())!;
  expect(Math.abs(drawn.x + drawn.width / 2 - (frame.x + frame.width / 2))).toBeLessThan(2);

  await page.locator("[data-voice-end]").click();
  await expect(bar).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toBeVisible();
});

test("a command still running in a terminal is in orbit around the Orb, and its idle shell is not", async ({ page, request }) => {
  await chooseLayout(request, "stage");
  await openApp(page);
  const satellites = page.locator("[data-orb-satellite]");
  await say(page, "mở terminal giúp tôi");
  const card = page.locator("[data-host-card='terminal-session']").last();
  await expect(card).toHaveAttribute("data-terminal-phase", "attached", { timeout: 20_000 });
  // The turn that opened it is over; an open shell running nothing is not work.
  await expect(page.locator("[data-stage-stop]")).toBeDisabled({ timeout: 20_000 });
  const idle = await satellites.count();

  await card.locator("[data-terminal-screen='true']").click();
  await page.keyboard.type("sleep 60");
  await page.keyboard.press("Enter");
  await expect(satellites).toHaveCount(idle + 1, { timeout: 15_000 });
  // It circles outside the glass, where it can be seen.
  const orb = (await page.locator(".cc-onstage-orb").boundingBox())!;
  const dot = (await satellites.last().boundingBox())!;
  expect(Math.hypot(dot.x + dot.width / 2 - (orb.x + orb.width / 2), dot.y + dot.height / 2 - (orb.y + orb.height / 2))).toBeGreaterThan(orb.width / 2);
  await page.keyboard.press("Control+C");
  await expect(satellites).toHaveCount(idle, { timeout: 15_000 });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("every header control and the command bar fit the window", async ({ page, request }) => {
    await chooseLayout(request, "stage");
    await openApp(page);
    for (const selector of ["[data-stage-library]", "[data-stage-theme]", "[data-settings]", "[data-stage-chat-toggle]", "[data-composer]", "[data-stage-stop]"]) {
      const box = (await page.locator(selector).boundingBox())!;
      expect(box.x, selector).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, selector).toBeLessThanOrEqual(390);
    }
    // Their words are gone from view and not from the accessible names.
    await expect(page.locator("[data-stage-stop]")).toHaveAccessibleName("Dừng việc đang chạy");
    await expect(page.locator("[data-stage-chat-toggle]")).toHaveAccessibleName("Chat");
  });

  test("the inbox count and the composer's hint are not cut short", async ({ page, request }) => {
    await chooseLayout(request, "stage");
    await openApp(page);
    await say(page, "hỏi tôi");
    const mark = page.locator('[data-inbox-mark="waiting"]');
    await expect(mark).toBeVisible({ timeout: 20_000 });
    // The mark shows its bell and dot and keeps the count for assistive tech, rather than showing half the words.
    await expect(mark).toHaveAccessibleName(/việc chờ bạn/);
    expect((await mark.locator("span:not(.cc-dot)").boundingBox())!.width).toBeLessThanOrEqual(1);
    const overflow = () =>
      page.locator("[data-composer]").evaluate((area: HTMLTextAreaElement) => {
        const style = getComputedStyle(area);
        const context = document.createElement("canvas").getContext("2d")!;
        context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
        return context.measureText(area.placeholder).width - (area.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
      });
    await expect(page.locator("[data-composer]")).toHaveAttribute("placeholder", "Nhắn gì cũng được…");
    await expect.poll(overflow).toBeLessThanOrEqual(0);
  });
});

test("between a phone and a desktop the project's name and the header's controls keep clear of each other", async ({ page, request }) => {
  await page.setViewportSize({ width: 640, height: 800 });
  await chooseLayout(request, "stage");
  await openApp(page);
  await say(page, "hỏi tôi");
  await expect(page.locator('[data-inbox-mark="waiting"]')).toBeVisible({ timeout: 20_000 });
  for (const width of [600, 620, 640]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(async () => {
        const pill = (await page.locator("[data-stage-project]").boundingBox())!;
        const status = (await page.locator(".cc-status").boundingBox())!;
        return { wide: pill.width >= 44, clear: pill.x + pill.width <= status.x };
      }, { message: `${width}px` })
      .toEqual({ wide: true, clear: true });
  }
});

test("with a sideways phone's keyboard up, the closed stage keeps the command bar on the screen", async ({ page, request }) => {
  await page.setViewportSize({ width: 740, height: 360 });
  await chooseLayout(request, "stage");
  await openApp(page);
  await page.locator("[data-composer]").fill("một hai ba");
  // What is left above an open keyboard.
  await page.setViewportSize({ width: 740, height: 170 });
  await expect(page.locator("[data-composer]")).toBeInViewport({ ratio: 1 });
});

for (const [where, size] of [["a card beside the Orb", { width: 1440, height: 900 }], ["a row of the transcript", { width: 1000, height: 800 }]] as const) {
  test(`a question still waiting from an earlier turn stays on the stage as ${where}`, async ({ page, request }) => {
    await page.setViewportSize(size);
    await chooseLayout(request, "stage");
    await openApp(page);
    await say(page, "hỏi tôi");
    const question = page.locator("[data-question-kind='single-choice']");
    await expect(question).toBeVisible({ timeout: 20_000 });
    await say(page, MESSAGE);
    await expect(page.locator('[data-role="user"]')).toContainText(MESSAGE, { timeout: 15_000 });
    await expect(page.locator('[data-role="assistant"]').last()).toContainText(FIXTURE_REPLY, { timeout: 20_000 });

    await expect(question).toBeVisible();
    await expect(page.locator("[data-stage-result] [data-question-kind]")).toHaveCount(where === "a card beside the Orb" ? 1 : 0);
    await question.getByRole("button", { name: /Dự án hiện tại/ }).click();
    // Answered, it is history again: the next turn's stage does not keep it.
    await expect(page.locator("[data-question-kind][data-answered='false']")).toHaveCount(0, { timeout: 15_000 });
    await say(page, `${MESSAGE} nữa`);
    await expect(page.locator('[data-role="user"]')).toContainText("nữa", { timeout: 15_000 });
    await expect(question).toHaveCount(0);
  });
}

test("without WebGL the orb is cut to its ball instead of drawing a dark square", async ({ page, request }) => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
      return kind.startsWith("webgl") ? null : Reflect.apply(original, this, [kind, ...rest]);
    } as typeof original;
  });
  await chooseLayout(request, "stage");
  await openApp(page);
  const orb = page.locator('.cc-onstage-orb canvas[data-orb="fallback"]');
  await expect(orb).toBeVisible({ timeout: 20_000 });
  expect(await orb.evaluate((node) => getComputedStyle(node).clipPath)).toBe("circle(27%)");
  await page.screenshot({ path: "/tmp/stage-orb-fallback.png" });
});
