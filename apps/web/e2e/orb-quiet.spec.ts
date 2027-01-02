import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page } from "@playwright/test";
import { openVoiceScreen, test } from "./layout-journeys.ts";

import { closePageAfterEach } from "./close-page.ts";
import { lock, openApp, openDesktop, png, setNodeLanguage } from "./desktop-harness.ts";
import { asked, gateVoice, hearing, hide, openOrb, orb, rows, sounding, tray, watchSound } from "./orb-harness.ts";
import { startOwnNode } from "./own-node.ts";

/**
 * The Orb in a quiet room, in a hidden window, and when it cannot listen, with the chat closed throughout.
 *
 * The browser, its fake microphone, what it plays, the page and the node are real, and which words the voice provider
 * heard is scripted. That a window is hidden is said through the page's own visibility signal, and that the computer is
 * locked through the desktop shell's own message. A real lock, speaker and microphone are not tried here.
 */
test.afterEach(({ page }) => setNodeLanguage(page, "vi"));
closePageAfterEach();

const speaker = (page: Page) => page.locator("[data-voice-reply-sound]");
const microphone = (page: Page) => page.locator("[data-voice-mute]");

test("switching Clark's voice off stops it at once, keeps the captions and the choices, and leaves the microphone alone", async ({ page }) => {
  await watchSound(page);
  const voice = await gateVoice(page);
  // As narrow as the smallest window, where an answer could come in below the edge.
  await page.setViewportSize({ width: 375, height: 667 });
  await openApp(page, "vi");
  await voice.script("hỏi tôi một câu");
  await openOrb(page);
  voice.speak();
  const question = orb(page).locator("[data-voice-answer] [data-host-card='question']");
  await expect(question).toHaveAttribute("data-answered", "false", { timeout: 20_000 });
  await expect(question.locator("[data-question-option]").first()).toBeInViewport();
  voice.readAloud();
  await expect.poll(() => sounding(page)).toBeGreaterThan(0);

  await speaker(page).press("Enter");
  expect(await sounding(page)).toBe(0);
  await expect(speaker(page)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-voice-speaker="off"]')).toHaveText("Loa của Clark đang tắt");
  // Two states, said apart: the speaker is off, and the microphone is as the person left it.
  await expect(microphone(page)).toHaveAttribute("data-muted", "false");
  await expect(page.locator('[data-voice-state="listening"], [data-voice-state="speaking"]').first()).toBeVisible();
  expect(await hearing(page)).toBe(true);
  // What comes after is not played either.
  voice.readAloud();
  await expect(page.locator("[data-voice-transcript-agent]")).toBeVisible();
  expect(await sounding(page)).toBe(0);
  await microphone(page).press("Enter");
  await expect(microphone(page)).toHaveAttribute("data-muted", "true");
  await expect(page.locator('[data-voice-speaker="off"]')).toBeVisible();
  await expect.poll(() => hearing(page)).toBe(false);

  // The question is answered by a press, without the chat and without a word spoken.
  const choice = question.locator("[data-question-option]").first();
  const words = await choice.innerText();
  await choice.press("Enter");
  await expect(page.locator('[data-role="user"]').last()).toContainText(words.split("\n")[0]!, { timeout: 20_000 });

  // Folding the Orb away and bringing it back starts nothing.
  const before = await asked(page);
  await page.locator("[data-voice-minimize]").click();
  await page.locator("[data-voice-minimize]").click();
  await expect(microphone(page)).toHaveAttribute("data-muted", "true");
  expect(await hearing(page)).toBe(false);
  expect(await asked(page)).toBe(before);
  // The choice about the speaker is this device's, and is there the next time.
  await page.locator("[data-voice-end]").click();
  await openOrb(page);
  await expect(page.locator('[data-voice-speaker="off"]')).toBeVisible();
  await speaker(page).click();
  await expect(page.locator('[data-voice-speaker="off"]')).toHaveCount(0);
});

test("a hidden window stops listening, playing and moving, and coming back turns the microphone on for nobody", async ({ page }) => {
  await watchSound(page);
  const voice = await gateVoice(page);
  await page.addInitScript(() => {
    const scope = window as unknown as { __frames: number };
    const next = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => next((at) => ((scope.__frames += 1), callback(at)));
  });
  await openApp(page, "vi");
  await openOrb(page);
  voice.readAloud();
  await expect.poll(() => sounding(page)).toBeGreaterThan(0);
  const frames = () => page.evaluate(() => (window as unknown as { __frames: number }).__frames);
  const drawn = async () => {
    const from = await frames();
    await page.waitForTimeout(500);
    return (await frames()) - from;
  };
  expect(await drawn()).toBeGreaterThan(5);

  await hide(page, true);
  expect(await sounding(page)).toBe(0);
  await expect.poll(() => hearing(page)).toBe(false);
  expect(await drawn()).toBeLessThanOrEqual(2);
  const before = await asked(page);

  await hide(page, false);
  await expect(orb(page)).toContainText("Micro đã tắt khi cửa sổ bị ẩn");
  await expect(microphone(page)).toHaveAttribute("data-muted", "true");
  expect(await hearing(page)).toBe(false);
  expect(await asked(page)).toBe(before);
  expect(await drawn()).toBeGreaterThan(5);
  // The person turns it back on.
  await microphone(page).press("Enter");
  await expect(microphone(page)).toHaveAttribute("data-muted", "false");
  expect(await hearing(page)).toBe(true);
});

test("locking the computer stops the microphone and Clark's voice at once, and unlocking it starts neither", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "orb-lock-"));
  try {
    await watchSound(page);
    const voice = await gateVoice(page);
    await openDesktop(page, folder, { locale: "vi" });
    await openOrb(page);
    voice.readAloud();
    await expect.poll(() => sounding(page)).toBeGreaterThan(0);

    // The window stays in sight, as behind a lock screen that covers it.
    await lock(page, true);
    expect(await sounding(page)).toBe(0);
    expect(await hearing(page)).toBe(false);
    const before = await asked(page);
    voice.readAloud();
    // Hidden and shown again meanwhile, as some systems do: that is no reason to speak either.
    await hide(page, true);
    await hide(page, false);
    await lock(page, false);
    voice.readAloud();
    await expect(orb(page)).toContainText("Micro và giọng nói của Clark đã tắt khi máy bị khóa hoặc ngủ");
    await expect(microphone(page)).toHaveAttribute("data-muted", "true");
    await expect(page.locator('[data-voice-speaker="off"]')).toBeVisible();
    await page.waitForTimeout(300);
    expect([await sounding(page), await hearing(page), await asked(page)]).toEqual([0, false, before]);

    // One press goes on: Clark listens and can be heard again.
    await microphone(page).press("Enter");
    await expect(microphone(page)).toHaveAttribute("data-muted", "false");
    await expect(page.locator('[data-voice-speaker="off"]')).toHaveCount(0);
    expect(await hearing(page)).toBe(true);
    voice.readAloud();
    await expect.poll(() => sounding(page)).toBeGreaterThan(0);

    // Opened while the computer is locked, as when the person locked it right after asking.
    await page.locator("[data-voice-end]").click();
    await lock(page, true);
    await page.locator('button[data-voice-open="true"]').click();
    await expect(microphone(page)).toHaveAttribute("data-muted", "true");
    await expect.poll(() => hearing(page)).toBe(false);
    await lock(page, false);
    await expect(microphone(page)).toHaveAttribute("data-muted", "true");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the microphone check does not capture beside a talk with Clark", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "orb-mic-"));
  try {
    await watchSound(page);
    await openDesktop(page, folder, { locale: "vi" });
    await page.locator('button[data-voice-open="true"]').click();
    await expect.poll(() => hearing(page)).toBe(true);
    // The Orb covers the page; folded away, the talk goes on and Settings can be reached.
    await openVoiceScreen(page);
    await page.locator("[data-voice-minimize]").click();
    await page.locator('[data-settings="true"]').click();
    await page.locator("#cc-tab-devices").click();
    const before = await asked(page);
    await page.locator("[data-mic-ask]").click();
    await expect(page.locator('[data-mic-check="busy"]')).toBeVisible();
    // The browser was not asked for a second stream.
    expect(await asked(page)).toBe(before);
    expect(await hearing(page)).toBe(true);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("locking the computer also closes the photo's microphone and the microphone check, and opens neither again", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "orb-lock-"));
  try {
    await watchSound(page);
    await openDesktop(page, folder, { locale: "vi" });
    const locked = async () => {
      await expect.poll(() => hearing(page)).toBe(true);
      await lock(page, true);
      await expect.poll(() => hearing(page)).toBe(false);
      const before = await asked(page);
      await lock(page, false);
      await page.waitForTimeout(300);
      expect([await hearing(page), await asked(page)]).toEqual([false, before]);
    };

    await page.locator('[data-settings="true"]').click();
    await page.locator("#cc-tab-devices").click();
    await page.locator("[data-mic-ask]").click();
    await locked();
    await expect(page.locator('[data-mic-check="idle"]')).toBeVisible();
    await page.keyboard.press("Escape");

    await page.locator("[data-attachment-input]").setInputFiles({ name: "anh.png", mimeType: "image/png", buffer: png(320, 200) });
    await page.locator('[data-attachment-chip][data-attachment-state="ready"] [data-photo-edit]').click();
    const photo = page.locator("[data-photo-editor] [data-photo-voice]");
    await photo.press("Enter");
    await locked();
    await expect(photo).toHaveAttribute("aria-pressed", "false");
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("with reduced motion the Orb stands still, and its tray and controls work the same", async ({ page }) => {
  const folder = mkdtempSync(join(tmpdir(), "orb-still-"));
  try {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { world } = await openDesktop(page, folder, { grants: ["read", "storage", "export"], locale: "vi" });
    const file = join(folder, "anh.png");
    writeFileSync(file, png(20, 20));
    world.selection = { ok: true, source: { app: "Files" }, files: [file], folders: 0, virtual: 0, text: "" };
    await openOrb(page);
    const still = page.locator(".cc-voice-orb-canvas");
    await expect(still).toBeVisible();
    const first = await still.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
    await page.waitForTimeout(400);
    expect(await still.evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL())).toBe(first);
    world.pressed?.();
    await expect(rows(page, "suggested")).toHaveCount(1);
    const moving = await page.evaluate(() => document.getAnimations().filter((one) => one.playState === "running" && Number(one.effect?.getComputedTiming().duration) > 50).length);
    expect(moving).toBe(0);
    await rows(page).first().locator("[data-desk-remove]").press("Enter");
    await expect(tray(page)).toHaveCount(0);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("the keyboard stays on the Orb while it covers the page, and goes back to where it was", async ({ page }) => {
  await openApp(page, "vi");
  const opener = page.locator('button[data-voice-open="true"]');
  await opener.press("Enter");
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  await openVoiceScreen(page, "keyboard");
  const on = () => page.evaluate(() => {
    const here = document.activeElement;
    return here?.closest(".cc-voice") === null ? `behind the Orb: ${here.outerHTML.slice(0, 80)}` : (here?.getAttributeNames().find((name) => name.startsWith("data-voice-") || name.startsWith("data-tray-")) ?? "");
  });
  expect(await on(), "it is on the Orb from the start").not.toContain("behind");
  const round = async (key: "Tab" | "Shift+Tab"): Promise<string[]> => {
    const stops: string[] = [];
    for (let step = 0; step < 14; step += 1) {
      await page.keyboard.press(key);
      stops.push(await on());
    }
    expect(stops.filter((stop) => stop.startsWith("behind"))).toEqual([]);
    return [...new Set(stops)];
  };
  const forward = await round("Tab");
  expect(forward).toEqual(expect.arrayContaining(["data-tray-ways", "data-voice-mute", "data-voice-reply-sound", "data-voice-minimize", "data-voice-end", "data-voice-type-instead"]));
  expect((await round("Shift+Tab")).sort()).toEqual([...forward].sort());

  await page.locator("[data-voice-end]").press("Enter");
  await expect(orb(page)).toHaveCount(0);
  await expect(opener).toBeFocused();

  // Escape is heard also when a control that went away took the keyboard's place with it.
  await openOrb(page);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Tab");
  expect(await on()).not.toContain("behind");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Escape");
  await expect(orb(page)).toHaveCount(0);
  await expect(opener).toBeFocused();

  // Out of the way it covers nothing, and the page behind is there for the keyboard too.
  await opener.press("Enter");
  await openVoiceScreen(page, "keyboard");
  await page.locator("[data-voice-minimize]").press("Enter");
  await expect(page.getByRole("dialog")).not.toHaveAttribute("aria-modal", "true");
  await page.locator("[data-voice-type-instead]").focus();
  await page.keyboard.press("Tab");
  expect(await on()).toContain("behind");
});

test("the keyboard stays on the Orb in a browser that cannot be asked what is visible", async ({ page }) => {
  await page.addInitScript(() => { Reflect.deleteProperty(Element.prototype, "checkVisibility"); });
  await openApp(page, "vi");
  await page.locator('button[data-voice-open="true"]').press("Enter");
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  await openVoiceScreen(page, "keyboard");
  for (const key of ["Tab", "Shift+Tab"]) for (let step = 0; step < 14; step += 1) {
    await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement?.closest(".cc-voice") !== null), `${key} ${String(step)}`).toBe(true);
  }
});

/** From an Orb that cannot listen: the one way to go on in writing, without the chat having been opened. */
async function stillTypes(page: Page, words: string): Promise<void> {
  await page.locator("[data-voice-type-instead]").press("Enter");
  await expect(orb(page)).toHaveCount(0);
  await expect(page.locator("[data-composer]")).toBeFocused();
  await page.keyboard.type(words);
  await page.keyboard.press("Enter");
  await expect(page.locator('[data-role="user"]').last()).toContainText(words, { timeout: 20_000 });
}

test("a microphone that is not allowed is said with one next step on the Orb, and typing goes on", async ({ page }) => {
  await page.addInitScript(() => {
    const ask = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    const scope = window as unknown as { __allowed: boolean };
    scope.__allowed = false;
    navigator.mediaDevices.getUserMedia = (constraints) => (scope.__allowed ? ask(constraints) : Promise.reject(new DOMException("no", "NotAllowedError")));
  });
  await openApp(page, "vi");
  await page.locator('button[data-voice-open="true"]').press("Enter");
  const trouble = page.locator('[data-voice-trouble="microphone-denied"]');
  await expect(trouble.getByRole("alert")).toContainText("chưa được phép dùng micro");
  await expect(trouble.getByRole("button")).toHaveCount(1);
  // Allowed since, the same press starts it again where it was.
  await page.evaluate(() => ((window as unknown as { __allowed: boolean }).__allowed = true));
  await page.locator("[data-voice-try-again]").press("Enter");
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  await expect(trouble).toHaveCount(0);

  await page.evaluate(() => ((window as unknown as { __allowed: boolean }).__allowed = false));
  await page.locator("[data-voice-end]").click();
  await page.locator('button[data-voice-open="true"]').press("Enter");
  await expect(trouble).toBeVisible();
  await stillTypes(page, "Chào Clark, tui viết nè");
});

test("a voice session that expired is said with one next step on the Orb, keeps the tray, and typing goes on", async ({ page }) => {
  const voice = await gateVoice(page);
  await page.setViewportSize({ width: 375, height: 667 });
  await openApp(page, "vi");
  await openOrb(page);
  await page.locator("[data-tray-ways]").press("Enter");
  const chooser = page.waitForEvent("filechooser");
  await page.locator("[data-tray-pick]").press("Enter");
  await (await chooser).setFiles({ name: "giu-lai.png", mimeType: "image/png", buffer: png(20, 20) });
  await expect(rows(page, "attached")).toHaveCount(1);
  voice.fromNode(JSON.stringify({ type: "state", state: "failed", detail: "" }));
  const trouble = page.locator('[data-voice-trouble="ended"]');
  await expect(trouble.getByRole("alert")).toContainText("đã hết giờ hoặc mất kết nối");
  await expect(trouble.getByRole("button")).toHaveCount(1);
  await expect(trouble.getByRole("button")).toBeInViewport();
  // The tray offers no second way to start, and does not say Clark is listening.
  await expect(page.locator("[data-tray-talk]")).toBeHidden();
  await expect(page.locator("[data-tray-talking]")).toHaveCount(0);
  await expect(rows(page, "attached")).toHaveCount(1);
  await page.locator("[data-voice-try-again]").press("Enter");
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
  await expect(rows(page, "attached")).toHaveCount(1);

  await rows(page).first().locator("[data-desk-remove]").press("Enter");
  voice.fromNode(JSON.stringify({ type: "state", state: "failed", detail: "" }));
  await expect(trouble).toBeVisible();
  await stillTypes(page, "Phiên hết hạn nên tui viết");
});

test("without a voice provider the Orb says so, asks for the key there, and typing goes on", async ({ page }) => {
  test.setTimeout(120_000);
  const node = await startOwnNode("no-voice", { CC_VOICE_FIXTURE: "0" });
  try {
    await page.addInitScript(() => localStorage.setItem("cc.locale", "vi"));
    await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
    const start = page.locator("[data-onboarding-start]");
    await expect(start.or(page.locator("[data-composer]"))).toBeVisible({ timeout: 20_000 });
    if (await start.isVisible()) await start.click();
    await page.locator('button[data-voice-open="true"]').press("Enter");
    await expect(page.locator('[data-voice-trouble="no-provider"]')).toContainText("Chưa có khoá cho dịch vụ giọng nói", { timeout: 15_000 });
    await expect(page.locator("[data-voice-key-ask]")).toBeVisible();
    await stillTypes(page, "Chưa có khoá nên tui viết");
  } finally {
    await node.stop();
  }
});
