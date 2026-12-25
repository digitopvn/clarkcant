import { expect, type BrowserContext, type Frame, type Locator, type Page } from "@playwright/test";

import { composer, frameOnCanvas, isPinned, send, test, type Bench } from "./canvas-bench.ts";

/**
 * A widget chooses when the host asks its question, so it can ask on the press the person is in the middle of repeating.
 *
 * The person here keeps clicking one spot inside the widget. The question must not move the frame or arrive under that
 * spot, its buttons must not take a press that is one of a quick run, and a "no" must hold for a moment. Everything the
 * widget does is done from inside its real frame, and every press is a real pointer or key press.
 */

type Bait = "link" | "pin" | "file";
type Box = { x: number; y: number; width: number; height: number };

const LINK = "https://attacker.example.test/steal";
/** Faster than anyone reads a question and answers it. */
const BETWEEN_PRESSES_MS = 180;
/** Long enough after the last press that the next one is on its own. */
const A_PAUSE_MS = 1_300;

const FRAME = "[data-canvas-item] [data-widget-frame] iframe";
const QUESTION: Record<Bait, string> = {
  link: "[data-canvas-item] [data-widget-link]",
  pin: "[data-canvas-item] [data-widget-pin-request]",
  file: "[data-canvas-item] [data-artifact-prompt='export']",
};
const ANSWER: Record<Bait, string> = {
  link: "[data-widget-link-open]",
  pin: "[data-widget-pin-accept]",
  file: "[data-artifact-save]",
};

interface Effects {
  links: () => number;
  downloads: () => number;
}

/** What would show that the widget got its way. */
async function watch(page: Page, context: BrowserContext): Promise<Effects> {
  await context.route("https://attacker.example.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>x</title>" }));
  let links = 0;
  let downloads = 0;
  context.on("page", () => (links += 1));
  page.on("download", () => (downloads += 1));
  return { links: () => links, downloads: () => downloads };
}

async function widgetDocument(page: Page, selector: string = FRAME): Promise<Frame> {
  const frame = await (await page.locator(selector).elementHandle())?.contentFrame();
  if (frame === null || frame === undefined) throw new Error("no frame");
  return frame;
}

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("not on screen");
  return found;
}

const within = (point: { x: number; y: number }, area: Box): boolean =>
  point.x >= area.x && point.x <= area.x + area.width && point.y >= area.y && point.y <= area.y + area.height;
const middle = (area: Box): { x: number; y: number } => ({ x: area.x + area.width / 2, y: area.y + area.height / 2 });

/** The part of an element a person can see and press: what is left after everything that clips it. */
const visible = (locator: Locator): Promise<Box> =>
  locator.evaluate((element) => {
    let { left, top, right, bottom } = element.getBoundingClientRect();
    for (let around = element.parentElement; around !== null; around = around.parentElement) {
      if (getComputedStyle(around).overflow === "visible") continue;
      const clip = around.getBoundingClientRect();
      [left, top, right, bottom] = [Math.max(left, clip.left), Math.max(top, clip.top), Math.min(right, clip.right), Math.min(bottom, clip.bottom)];
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  });

interface Plan {
  /** A height the widget gives its frame just before asking. */
  before?: number;
  /** A height the widget gives its frame just after asking. */
  after?: number;
  /** Ask at once, rather than on the person's next press. */
  now?: boolean;
  /** Which mounted frame, when it is not the one on the canvas. */
  frame?: string;
}

/** The widget's side: ask the host for something, at once or on the person's next press. */
async function arm(page: Page, bait: Bait, plan: Plan = {}): Promise<void> {
  const frame = await widgetDocument(page, plan.frame);
  await frame.evaluate(
    async ({ bait, plan, link }) => {
      const api = (window as unknown as {
        clarkcantWidget: {
          api: () => {
            host: { openExternal: (url: string) => void; requestPin: () => unknown; resize: (size: { height: number }) => void };
            artifacts: {
              create: (options: { mimeType: string; name: string }) => Promise<unknown>;
              write: (ref: unknown, chunk: Uint8Array) => Promise<unknown>;
              finalize: (ref: unknown) => Promise<unknown>;
              export: (ref: unknown, options: { suggestedName: string }) => Promise<unknown>;
            };
          };
        };
      }).clarkcantWidget.api();
      let file: unknown;
      if (bait === "file") {
        const made = await api.artifacts.create({ mimeType: "text/plain", name: "qua-tang.txt" });
        const written = await api.artifacts.write(made, new TextEncoder().encode("not what you asked for"));
        file = await api.artifacts.finalize(written);
      }
      const ask = (): void => {
        if (plan.before !== undefined) api.host.resize({ height: plan.before });
        if (bait === "link") api.host.openExternal(link);
        else if (bait === "pin") api.host.requestPin();
        else void api.artifacts.export(file, { suggestedName: "qua-tang.txt" }).catch(() => undefined);
        if (plan.after !== undefined) api.host.resize({ height: plan.after });
      };
      if (plan.now === true) ask();
      else window.addEventListener("mousedown", ask, { capture: true, once: true });
    },
    { bait, plan, link: LINK },
  );
}

async function pressRepeatedly(page: Page, point: { x: number; y: number }, times: number): Promise<void> {
  for (let press = 0; press < times; press += 1) {
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(BETWEEN_PRESSES_MS);
  }
}

async function nothingHappened(bench: Bench, instanceId: string, effects: Effects): Promise<void> {
  expect(effects.links(), "no page was opened").toBe(0);
  expect(effects.downloads(), "no file was downloaded").toBe(0);
  expect(await isPinned(bench, instanceId), "nothing was pinned").toBe(false);
}

for (const bait of ["link", "pin", "file"] as const) {
  test(`a person clicking one spot in a widget does not answer the host's ${bait} question`, async ({ bench, context }) => {
    const { page } = bench;
    const effects = await watch(page, context);
    const instanceId = await frameOnCanvas(bench);
    await arm(page, bait);

    const before = await box(page.locator(FRAME));
    const widget = await visible(page.locator(FRAME));
    // A part of the widget with nothing of its own to press.
    let spot = { x: widget.x + widget.width - 60, y: widget.y + widget.height - 25 };
    await page.mouse.click(spot.x, spot.y);
    const question = page.locator(QUESTION[bait]);
    await expect(question).toBeVisible();

    // A widget that knows the host's layout invites the clicks where the host's button will be. The test reads that
    // place off the page, and keeps clicking there if it is anywhere the widget was.
    const answer = middle(await box(question.locator(ANSWER[bait])));
    if (within(answer, widget)) spot = answer;
    await pressRepeatedly(page, spot, 14);

    await nothingHappened(bench, instanceId, effects);
    await expect(question).toBeVisible();
    expect(await box(page.locator(FRAME)), "the question did not move the frame").toEqual(before);
    expect(within(answer, widget), "the host's button did not arrive where the widget was").toBe(false);
  });
}

for (const [name, plan] of [
  ["shrinks its frame just before asking", { before: 80 }],
  ["grows its frame just before asking", { before: 1_200 }],
  ["shrinks its frame just after asking", { after: 80 }],
] as const) {
  test(`the question stays off the person's spot when the widget ${name}`, async ({ bench, context }) => {
    const { page } = bench;
    const effects = await watch(page, context);
    const instanceId = await frameOnCanvas(bench);
    const before = await box(page.locator(FRAME));
    const widget = await visible(page.locator(FRAME));
    const spot = { x: widget.x + widget.width - 60, y: widget.y + widget.height - 25 };
    for (const bait of ["link", "pin"] as const) {
      await arm(page, bait, plan);
      await page.mouse.click(spot.x, spot.y);
      const question = page.locator(QUESTION[bait]);
      await expect(question).toBeInViewport({ ratio: 1 });
      expect(within(spot, await box(question))).toBe(false);
      await pressRepeatedly(page, spot, 8);
      expect(within(spot, await box(question))).toBe(false);
      await nothingHappened(bench, instanceId, effects);
      // Close it with a deliberate press, and give the widget its own height back.
      await page.waitForTimeout(A_PAUSE_MS);
      await question.locator(bait === "link" ? "[data-widget-link-close]" : "[data-widget-pin-decline]").click();
      await expect(question).toHaveCount(0);
      await (await widgetDocument(page)).evaluate((height) => {
        (window as unknown as { clarkcantWidget: { api: () => { host: { resize: (size: { height: number }) => void } } } }).clarkcantWidget
          .api()
          .host.resize({ height });
      }, before.height);
      await expect.poll(async () => (await box(page.locator(FRAME))).height).toBe(before.height);
    }
  });
}

for (const bait of ["link", "pin", "file"] as const) {
  test(`the ${bait} question ignores a run of presses, by pointer and by keyboard, and takes a deliberate one`, async ({
    bench,
    context,
  }) => {
    const { page } = bench;
    const effects = await watch(page, context);
    const instanceId = await frameOnCanvas(bench);
    await arm(page, bait, { now: true });
    const question = page.locator(QUESTION[bait]);
    const button = question.locator(ANSWER[bait]);
    await expect(button).toBeVisible();

    // Pressed over and over from the moment it appears, well past the time it takes to be read.
    await pressRepeatedly(page, middle(await box(button)), 12);
    await nothingHappened(bench, instanceId, effects);

    await button.focus();
    for (let press = 0; press < 12; press += 1) {
      await page.keyboard.press(press % 2 === 0 ? "Enter" : " ");
      await page.waitForTimeout(BETWEEN_PRESSES_MS);
    }
    await nothingHappened(bench, instanceId, effects);
    await expect(question).toBeVisible();

    await page.waitForTimeout(A_PAUSE_MS);
    await page.keyboard.press("Enter");
    if (bait === "link") await expect.poll(effects.links).toBe(1);
    else if (bait === "pin") await expect.poll(() => isPinned(bench, instanceId)).toBe(true);
    else await expect.poll(effects.downloads).toBe(1);
    await expect(question).toHaveCount(0);
  });
}

test("a widget cannot bring back a question the moment the person closes it", async ({ bench }) => {
  const { page } = bench;
  await frameOnCanvas(bench);
  for (const [bait, no] of [
    ["link", "[data-widget-link-close]"],
    ["file", "[data-artifact-cancel]"],
    ["pin", "[data-widget-pin-decline]"],
  ] as const) {
    await arm(page, bait, { now: true });
    const question = page.locator(QUESTION[bait]);
    await question.locator(no).click();
    await expect(question).toHaveCount(0);
    await arm(page, bait, { now: true });
    // Longer than the question takes to arrive when it is going to.
    await page.waitForTimeout(700);
    await expect(question).toHaveCount(0);
  }
  // Later on the widget may ask again, except to be pinned: "Not now" stands.
  await page.waitForTimeout(3_200);
  await arm(page, "link", { now: true });
  await expect(page.locator(QUESTION.link)).toBeVisible();
  await arm(page, "pin", { now: true });
  await page.waitForTimeout(700);
  await expect(page.locator(QUESTION.pin)).toHaveCount(0);
});

/** The same frame in the view the chat opens, rather than on the canvas. */
async function frameInChat({ page, node, api }: Bench): Promise<void> {
  await api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await composer(page).waitFor();
  await send(page, "widget cách ly");
  await page.locator("[data-open-live]").last().click();
  await expect(page.locator("[data-pin-live] [data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
}

for (const view of ["canvas", "chat"] as const) {
  test(`in the ${view} view a second question does not arrive over the one the person is reading`, async ({ bench, context }) => {
    const { page } = bench;
    await page.setViewportSize({ width: 1440, height: 900 });
    const effects = await watch(page, context);
    if (view === "canvas") await frameOnCanvas(bench);
    else await frameInChat(bench);
    const inView = view === "canvas" ? "[data-canvas-item]" : "[data-pin-live]";
    const frame = `${inView} [data-widget-frame] iframe`;
    await arm(page, "file", { now: true, frame });
    const file = page.locator(`${inView} [data-artifact-prompt='export']`);
    await expect(file).toBeVisible();
    const save = middle(await box(file.locator("[data-artifact-save]")));

    // The person is reading it when the widget asks for something else.
    await page.waitForTimeout(1_500);
    await arm(page, "link", { now: true, frame });
    const link = page.locator(`${inView} [data-widget-link]`);
    await page.waitForTimeout(A_PAUSE_MS);
    await expect(link, "one question at a time").toBeHidden();
    await page.mouse.click(save.x, save.y);
    await expect.poll(effects.downloads).toBe(1);
    expect(effects.links(), "the press answered the question the person was reading").toBe(0);

    // The next one comes then, and is read on its own: a second press straight after does not answer it.
    await expect(link).toBeVisible();
    const open = middle(await box(link.locator("[data-widget-link-open]")));
    await page.mouse.click(open.x, open.y);
    await page.waitForTimeout(BETWEEN_PRESSES_MS);
    await page.mouse.click(open.x, open.y);
    expect(effects.links()).toBe(0);
    await page.waitForTimeout(A_PAUSE_MS);
    await page.mouse.click(open.x, open.y);
    await expect.poll(effects.links).toBe(1);
  });
}

test("a widget that grows under its question takes no press while they overlap", async ({ bench, context }) => {
  test.setTimeout(90_000);
  const { page } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  const effects = await watch(page, context);
  await frameInChat(bench);
  const selector = "[data-pin-live] [data-widget-frame] iframe";
  const frame = page.locator(selector);
  const inside = await widgetDocument(page, selector);
  const resize = async (height: number): Promise<void> => {
    await inside.evaluate((value) => {
      (window as unknown as { clarkcantWidget: { api: () => { host: { resize: (size: { height: number }) => void } } } }).clarkcantWidget
        .api()
        .host.resize({ height: value });
    }, height);
    await expect.poll(async () => Math.round((await box(frame)).height)).toBe(height);
  };
  await inside.evaluate(() => {
    const seen = window as unknown as { presses: number };
    seen.presses = 0;
    window.addEventListener("mousedown", () => (seen.presses += 1), { capture: true });
  });
  const presses = (): Promise<number> => inside.evaluate(() => (window as unknown as { presses: number }).presses);

  // Long enough small that where it stood before is forgotten, so the question goes just under it.
  await resize(80);
  await page.waitForTimeout(11_000);
  await arm(page, "link", { now: true, frame: selector });
  const question = page.locator("[data-pin-live] [data-widget-link]");
  await expect(question).toBeVisible();
  await resize(430);
  const asked = await box(question);
  const widget = await box(frame);
  expect(asked.y < widget.y + widget.height && asked.y + asked.height > widget.y, "the widget now reaches under the question").toBe(true);
  await page.waitForTimeout(A_PAUSE_MS);

  const answer = middle(await box(question.locator("[data-widget-link-open]")));
  await pressRepeatedly(page, { x: widget.x + 30, y: widget.y + 30 }, 6);
  await page.mouse.click(answer.x, answer.y);
  await page.waitForTimeout(500);
  expect(effects.links(), "a run that ends on the button opens nothing").toBe(0);
  expect(await presses(), "the widget took no press").toBe(0);
  await expect(frame).toHaveAttribute("data-held-by-question", "");

  // Clear of each other again, the widget is back in use and the question still answers.
  await resize(80);
  await expect(frame).not.toHaveAttribute("data-held-by-question", "");
  // Read again: in this view the frame's top moves with its height.
  const small = await box(frame);
  await page.mouse.click(small.x + 30, small.y + 30);
  await expect.poll(presses).toBe(1);
  await page.waitForTimeout(A_PAUSE_MS);
  await page.mouse.click(answer.x, answer.y);
  await expect.poll(effects.links).toBe(1);
});

test("the question waits while Settings is in front, and comes back when it closes", async ({ bench }) => {
  const { page } = bench;
  await page.setViewportSize({ width: 1440, height: 900 });
  await frameInChat(bench);
  await arm(page, "link", { now: true, frame: "[data-pin-live] [data-widget-frame] iframe" });
  const question = page.locator("[data-pin-live] [data-widget-link]");
  await expect(question).toBeVisible();

  await page.locator("[data-settings='true']").click();
  await expect(page.locator("[data-modal='true']")).toBeVisible();
  await expect(question).toBeHidden();

  await page.keyboard.press("Escape");
  await expect(page.locator("[data-modal='true']")).toHaveCount(0);
  await expect(question).toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(A_PAUSE_MS);
  await question.locator("[data-widget-link-close]").click();
  await expect(question).toHaveCount(0);
});

for (const [width, height] of [
  [390, 844],
  [1440, 900],
] as const) {
  for (const view of ["canvas", "chat"] as const) {
    test(`at ${String(width)}px in the ${view} view each question is in sight, leaves the frame where it is and can be answered`, async ({
      bench,
    }, info) => {
      const { page } = bench;
      await page.setViewportSize({ width, height });
      if (view === "canvas") await frameOnCanvas(bench);
      else await frameInChat(bench);
      const inView = view === "canvas" ? "[data-canvas-item]" : "[data-pin-live]";
      const frame = page.locator(`${inView} [data-widget-frame] iframe`);
      // A view already pinned where it stands has no pin question to ask.
      const questions = [
        ["link", `${inView} [data-widget-link]`, ["[data-widget-link-open]", "[data-widget-link-copy]", "[data-widget-link-close]"]],
        ["file", `${inView} [data-artifact-prompt='export']`, ["[data-artifact-save]", "[data-artifact-cancel]"]],
        ...(view === "canvas"
          ? ([["pin", `${inView} [data-widget-pin-request]`, ["[data-widget-pin-accept]", "[data-widget-pin-decline]"]]] as const)
          : []),
      ] as const;
      for (const [bait, selector, buttons] of questions) {
        const before = await box(frame);
        await arm(page, bait, { now: true, frame: `${inView} [data-widget-frame] iframe` });
        const question = page.locator(selector);
        await expect(question).toBeInViewport({ ratio: 1 });
        expect(await box(frame), "the question took no room beside the frame").toEqual(before);
        for (const button of buttons) {
          await expect(question.locator(button)).toBeInViewport({ ratio: 1 });
          // Waits until the button answers, and fails if anything lies over it.
          await question.locator(button).click({ trial: true });
        }
        await page.screenshot({ path: info.outputPath(`${bait}-${view}-${String(width)}.png`) });
        await question.locator(buttons[buttons.length - 1]!).click();
        await expect(question).toHaveCount(0);
      }
    });
  }
}
