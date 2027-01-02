import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";

import { expect, type Browser, type Locator, type Page } from "@playwright/test";
import { STAGE_RUN, openVoiceScreen, test } from "./layout-journeys.ts";

import { BETWEEN_PRESSES_MS, speak } from "./canvas-bench.ts";
import { openBench } from "./journeys/release-bench.ts";
import { rgbaPng } from "../../runtime/src/test-support/fake-image-service.ts";
import { ORDINARY_USER, startOwnNode, type OwnNode } from "./own-node.ts";
import {
  PHONE, TABLET, apiOf, canvasMark, composer, keptText, noteOf, openScreen, putNotes, sceneNow, send, work, type Api, type Screen,
} from "./screens-bench.ts";

/**
 * One person's work on three screens: what the phone shows of it, what it holds back, and what each screen keeps to
 * itself. The browsers are Chromium with a phone's and a tablet's size, touch and page layout; no journey here says how a
 * real phone behaves.
 */
const PICTURES = process.env["CC_PHONE_PICTURES"] ?? join(tmpdir(), "clarkcant-phone-pictures");
const shoot = async (page: Page, name: string): Promise<void> => {
  mkdirSync(PICTURES, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(PICTURES, `${name}.png`) });
};

const FIX = "Giao Claude sửa getUserId trong demo-app";
const FIXED = "export function getUserId() { return 3; }";
const SHORT = "thử audio giả lập";
const TALK = "Fixture đã nhận câu bạn nói";
const DAY = 24 * 60 * 60_000;

test.describe.configure({ timeout: 180_000 });
test.use({ storageState: { cookies: [], origins: [] } });

let node: OwnNode | undefined;
let api: Api;
let screens: Screen[] = [];
const open = async (...args: Parameters<typeof openScreen> extends [infer B, infer N, ...infer Rest] ? [B, N, ...Rest] : never): Promise<Screen> => {
  const screen = await openScreen(...args);
  screens.push(screen);
  return screen;
};
const ownNode = async (label: string, ...options: [fixtures?: Record<string, string>, user?: typeof ORDINARY_USER]): Promise<OwnNode> => {
  node = await startOwnNode(label, ...options);
  api = apiOf(node);
  return node;
};
test.afterEach(async ({ browserName: _ }, info) => {
  // Every one of the pages: what went wrong on one screen is often seen on another.
  if (info.status !== info.expectedStatus) for (const [index, { page }] of screens.entries()) await shoot(page, `failed-${info.title.slice(0, 40)}-${String(index)}`).catch(() => undefined);
  for (const { context } of screens) await context.close();
  screens = [];
  await node?.stop();
  node = undefined;
});

/** Where one screen looks: no other screen may change it. */
const lookedAt = (page: Page): Promise<unknown> =>
  page.evaluate(() => ({
    chosen: [...document.querySelectorAll<HTMLElement>("[data-canvas-item][data-chosen]")].map((item) => item.dataset.canvasItem),
    places: [...document.querySelectorAll<HTMLElement>("[data-canvas-item]")].map((item) => [item.dataset.canvasItem, Math.round(item.getBoundingClientRect().x), Math.round(item.getBoundingClientRect().y)]).slice(0, 2),
  }));

test("work given out on the desktop is followed on the phone, noted on the tablet and taken up again as it was left", async ({ browser }) => {
  const bench = await openBench(browser, "chat", true);
  const { page: desktop, agents } = bench;
  try {
    await putNotes(bench.api, ["sitem_plan", "Kế hoạch mở quán", 0], ["sitem_menu", "Thực đơn", 360]);
    agents.script("claude", `[[wait fix]][[write account.ts|${FIXED}]]`);
    await bench.tell(FIX);
    await expect.poll(() => agents.reached("claude", "fix"), { timeout: 30_000 }).toBe(true);
    await desktop.keyboard.press("Control+Backslash");
    await expect(desktop.locator("[data-canvas-item]")).toHaveCount(2);
    for (let step = 0; step < 2; step += 1) await desktop.keyboard.press("-");
    // Two steps out, and each of them glides to where it goes.
    await expect.poll(async () => { const at = JSON.stringify(await lookedAt(desktop)); await desktop.waitForTimeout(600); return at === JSON.stringify(await lookedAt(desktop)); }).toBe(true);
    const before = await lookedAt(desktop);
    await composer(desktop).fill("viết dở trên máy tính");

    const phone = await open(browser, bench.node, "phone");
    await canvasMark(phone.page).tap();
    const running = phone.page.locator("[data-phone-section='running'] [data-phone-task]");
    await expect(running).toHaveCount(1);
    await running.locator("button").first().tap();
    await expect(running.locator(".cc-phone-detail")).toBeVisible();
    await shoot(phone.page, "phone-running");
    expect(await phone.heard(), "looking at running work opens nothing").toEqual({ microphones: 0, voices: 0, notices: [] });
    expect(phone.calls()).toBe(0);

    agents.release("claude", "fix");
    const ended = phone.page.locator("[data-phone-section='ended'] [data-phone-task]");
    await expect(ended).toHaveAttribute("data-task-state", "done", { timeout: 30_000 });
    // It was open while it ran and stays open: the change comes to the person.
    await ended.locator("[data-diff-status]").tap();
    await ended.locator("[data-selected-patch-open]").tap();
    await expect(ended.locator("[data-selected-patch]")).toContainText(`+${FIXED}`);
    const wide = await phone.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(wide, "nothing is wider than the phone").toBeLessThanOrEqual(0);
    await ended.locator("[data-selected-patch]").scrollIntoViewIfNeeded();
    await shoot(phone.page, "phone-change");

    const tablet = await open(browser, bench.node, "tablet");
    await canvasMark(tablet.page).tap();
    await expect(tablet.page.locator(".cc-shell")).toHaveAttribute("data-canvas-open", "beside");
    await expect(tablet.page.locator("[data-canvas-item]")).toHaveCount(2);
    await tablet.page.locator("[data-canvas-item='sitem_menu'] [data-canvas-grip], [data-canvas-item='sitem_menu'] header").first().tap();
    await tablet.page.locator("[data-canvas-tool='note']").tap();
    await expect(tablet.page.locator("[data-canvas-item]")).toHaveCount(3);
    await tablet.page.keyboard.type("Thêm món chay cho thứ sáu");
    await shoot(tablet.page, "tablet-note");
    await tablet.page.locator("[data-canvas-tool='map']").tap();
    await expect.poll(async () => (await sceneNow(bench.api)).items.map(({ title, note }) => `${title ?? ""}|${note ?? ""}`)).toContain("Về Thực đơn|Thêm món chay cho thứ sáu");

    await desktop.bringToFront();
    await expect(desktop.locator("[data-canvas-item]")).toHaveCount(3, { timeout: 15_000 });
    expect(await lookedAt(desktop), "the desktop looks where it looked").toEqual(before);
    await expect(composer(desktop)).toHaveValue("viết dở trên máy tính");
    await shoot(desktop, "desktop-resumed");

    const record = bench.record();
    expect(record.done.filter(({ kind }) => kind === "code"), "one piece of work, whoever looks").toHaveLength(1);
    expect(record.messages.filter(({ byPerson }) => byPerson)).toHaveLength(1);
    expect(agents.notes("claude", "launches")).toHaveLength(1);
  } finally {
    await bench.close();
  }
});

test("the phone shows a reply even when reading the list takes longer than a refresh", async ({ browser }) => {
  const home = await ownNode("slow lists");
  const { page } = await open(browser, home, "phone");
  let reads = 0;
  await page.route("**/work?includeFinished=1", async (route) => {
    reads += 1;
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    await route.fulfill({ response });
  });
  await canvasMark(page).tap();
  await expect(page.locator("[data-phone-empty]")).toBeVisible({ timeout: 12_000 });
  expect(reads).toBeGreaterThan(0);
  await expect(page.locator("[data-phone-away]")).toHaveCount(0);
});

test("a running task opened on the phone starts neither microphone nor speech, and taking the talk over is asked for and told", async ({ browser }) => {
  const home = await ownNode("talking");
  const desktop = await open(browser, home, "desktop");
  await send(desktop.page, SHORT);
  await expect(desktop.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  const phone = await open(browser, home, "phone");

  await api("POST", "/voice-fixture/words", { words: SHORT });
  await desktop.page.locator("button[data-voice-open='true']").click();
  await expect.poll(async () => (await desktop.heard()).voices, { timeout: 30_000 }).toBeGreaterThan(0);
  await canvasMark(phone.page).tap();
  await expect(work(phone.page)).toBeVisible();
  await phone.page.waitForTimeout(2_000);
  expect(await phone.heard(), "the answer is spoken on one screen").toEqual({ microphones: 0, voices: 0, notices: [] });
  expect(phone.calls()).toBe(0);

  // Pressing the microphone asks first, and still opens nothing.
  await phone.page.locator("[data-phone-close]").tap();
  await phone.page.locator("button[data-voice-open='true']").tap();
  const notice = phone.page.locator("[data-screens-notice='asking']");
  await expect(notice).toBeVisible();
  await shoot(phone.page, "phone-asks");
  expect((await phone.heard()).microphones).toBe(0);
  await expect(desktop.page.locator("[data-voice-end]"), "the desktop goes on until somebody says so").toBeVisible();

  await notice.locator("[data-screens-here]").tap();
  await expect(desktop.page.locator("[data-screens-notice='moved']")).toBeVisible({ timeout: 15_000 });
  await expect(desktop.page.locator("[data-voice-end]")).toHaveCount(0);
  await shoot(desktop.page, "desktop-told");
  await expect(phone.page.locator("[data-voice-end]")).toBeVisible({ timeout: 15_000 });
  await expect.poll(phone.calls).toBe(1);
  expect((await desktop.heard()).microphones, "nothing opened it again").toBe(1);
});

test("a press right after another screen opened its microphone asks first, before this one has heard of it", async ({ browser }) => {
  const home = await ownNode("just opened");
  const desktop = await open(browser, home, "desktop");
  await send(desktop.page, SHORT);
  await expect(desktop.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  // The computer hears that it is the only one, and then nothing more until somebody presses something there.
  const alone = desktop.page.waitForResponse((response) => response.request().method() === "PUT" && response.url().includes("/workspace/screens/"));
  await desktop.look(true);
  await alone;
  let pressed = false;
  await desktop.page.route("**/workspace/screens/*", (route) => (pressed ? route.continue() : undefined));
  const phone = await open(browser, home, "phone");
  await phone.page.locator("button[data-voice-open='true']").tap();
  await expect(phone.page.locator("[data-voice-end]")).toBeVisible();
  await expect.poll(phone.calls).toBe(1);
  pressed = true;
  await desktop.page.locator("button[data-voice-open='true']").click();
  await expect(desktop.page.locator("[data-screens-notice='asking']")).toBeVisible();
  expect((await desktop.heard()).microphones, "nothing opened before the person chose").toBe(0);
  await expect(phone.page.locator("[data-voice-end]"), "the phone was not cut off").toBeVisible();
});

test("a voice view that failed does not hold the talk, and one whose microphone is off does", async ({ browser }) => {
  const home = await ownNode("silenced");
  const desktop = await open(browser, home, "desktop");
  await send(desktop.page, SHORT);
  await expect(desktop.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  const phone = await open(browser, home, "phone");
  const microphone = (allowed: boolean): Promise<void> => desktop.page.evaluate((given) => {
    const media = navigator.mediaDevices as { getUserMedia: unknown; __real?: unknown };
    media.__real ??= media.getUserMedia;
    media.getUserMedia = given ? media.__real : () => Promise.reject(new DOMException("denied", "NotAllowedError"));
  }, allowed);
  const shell = desktop.page.locator(".cc-shell");
  await microphone(false);
  const over = desktop.page.waitForResponse((response) => response.request().method() === "PUT" && response.request().postData()?.includes('"voice":false') === true);
  await desktop.page.locator("button[data-voice-open='true']").click();
  const again = desktop.page.locator("[data-voice-try-again]");
  await expect(again).toBeVisible();
  await over;
  await expect(shell).toHaveAttribute("data-agent-state", "idle");

  // Nobody is asked about a screen that has no voice conversation.
  await phone.page.locator("button[data-voice-open='true']").tap();
  await expect(phone.page.locator("[data-voice-state='listening']")).toBeVisible();
  await expect(phone.page.locator("[data-screens-notice]")).toHaveCount(0);
  await expect(again, "its view is as it was left").toBeVisible();

  // Starting again there is a press like the first.
  await microphone(true);
  await again.click();
  const asking = desktop.page.locator("[data-screens-notice='asking']");
  await expect(asking).toBeVisible();
  await expect(again, "nothing starts until the person chose").toBeVisible();
  // Escape on that question leads back to the voice view. It answers nothing and closes nothing, however long it is held.
  await asking.locator("[data-screens-here]").focus();
  for (let held = 0; held < 3; held += 1) await desktop.page.keyboard.down("Escape");
  await desktop.page.keyboard.up("Escape");
  await expect(desktop.page.locator(".cc-voice")).toBeFocused();
  await expect(asking).toBeVisible();
  await expect(again).toBeVisible();
  await expect(phone.page.locator("[data-voice-state='listening']"), "the phone keeps the talk").toBeVisible();
  await asking.locator("[data-screens-here]").click();
  await expect(phone.page.locator("[data-screens-notice='moved']")).toBeVisible({ timeout: 15_000 });
  await expect(desktop.page.locator("[data-voice-state='listening']")).toBeVisible({ timeout: 15_000 });
  await expect(shell).toHaveAttribute("data-agent-state", "listening");

  // With its microphone off it does not listen, and says so. The conversation is still there, so the phone asks for it.
  await desktop.page.locator("[data-voice-mute]").click();
  await expect(shell).toHaveAttribute("data-agent-state", "idle");
  await phone.page.locator("[data-screens-stay]").tap();
  await phone.page.locator("button[data-voice-open='true']").tap();
  const phoneAsks = phone.page.locator("[data-screens-notice='asking']");
  await expect(phoneAsks).toBeVisible();
  await phoneAsks.locator("[data-screens-here]").tap();
  await expect(desktop.page.locator("[data-screens-notice='moved']")).toBeVisible({ timeout: 15_000 });
  await expect(phone.page.locator("[data-voice-state='listening']")).toBeVisible({ timeout: 15_000 });
});

test("the photo's microphone asks first, holds the talk while it is on, and lets it go", async ({ browser }) => {
  const home = await ownNode("photo talk");
  const desktop = await open(browser, home, "desktop");
  await send(desktop.page, SHORT);
  await expect(desktop.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  await desktop.page.locator("[data-attachment-input]").setInputFiles({ name: "quan-ca-phe.png", mimeType: "image/png", buffer: photo() });
  await desktop.page.locator("[data-transfer-upload]").click();
  await desktop.page.locator("[data-attachment-chip][data-attachment-state='ready'] [data-photo-edit]").click();
  const microphone = desktop.page.locator("[data-photo-voice]");
  await expect(microphone).toBeEnabled();
  const phone = await open(browser, home, "phone");
  await phone.page.locator("button[data-voice-open='true']").tap();
  await expect(phone.page.locator("[data-voice-state='listening']")).toBeVisible();

  // This microphone takes one instruction and closes, so the next one takes longer to say than the rest of the journey.
  await api("POST", "/voice-fixture/words", { words: SHORT, seconds: 30 });
  // By keyboard: the question is drawn above the editor, and Tab goes round both.
  await microphone.press("Enter");
  const asking = desktop.page.locator("[data-screens-notice='asking']");
  await expect(asking).toBeVisible();
  expect(desktop.calls(), "nothing opened before the person chose").toBe(0);
  const here = asking.locator("[data-screens-here]");
  for (let step = 0; step < 40 && !(await here.evaluate((button) => button === document.activeElement)); step += 1) {
    await desktop.page.keyboard.press("Tab");
    expect(await desktop.page.evaluate(() => document.activeElement?.closest("[data-modal='true'], [data-over-dialogs]") !== null), "Tab stays in the editor and the question above it").toBe(true);
  }
  await expect(here).toBeFocused();
  await desktop.page.keyboard.press("Enter");
  await expect(phone.page.locator("[data-screens-notice='moved']")).toBeVisible({ timeout: 15_000 });
  await expect(microphone).toHaveAttribute("aria-pressed", "true", { timeout: 15_000 });

  // It has the talk now, so the phone asks, and taking it back turns this microphone off and leaves the photo open.
  await phone.page.locator("[data-screens-stay]").tap();
  await phone.page.locator("button[data-voice-open='true']").tap();
  await phone.page.locator("[data-screens-notice='asking'] [data-screens-here]").tap();
  await expect(microphone).toHaveAttribute("aria-pressed", "false", { timeout: 15_000 });
  await expect(desktop.page.locator("[data-screens-notice='moved']")).toBeVisible();
  await expect(desktop.page.locator("[data-photo-editor]")).toBeVisible();
  await expect(phone.page.locator("[data-voice-end]")).toBeVisible({ timeout: 15_000 });
});

test("a photo closed right after its microphone was pressed opens no conversation instead", async ({ browser }) => {
  const home = await ownNode("photo closed");
  const desktop = await open(browser, home, "desktop");
  await send(desktop.page, SHORT);
  await expect(desktop.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  await desktop.page.locator("[data-attachment-input]").setInputFiles({ name: "quan-ca-phe.png", mimeType: "image/png", buffer: photo() });
  await desktop.page.locator("[data-transfer-upload]").click();
  await desktop.page.locator("[data-attachment-chip][data-attachment-state='ready'] [data-photo-edit]").click();
  const microphone = desktop.page.locator("[data-photo-voice]");
  await expect(microphone).toBeEnabled();
  // The node takes a moment to say whether another screen has the talk, as it does over a slow line.
  await desktop.page.route("**/workspace/screens/*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await route.continue().catch(() => undefined);
  });
  await microphone.click();
  await desktop.page.keyboard.press("Escape");
  await expect(desktop.page.locator("[data-photo-editor]")).toHaveCount(0);
  await desktop.page.waitForTimeout(2_500);
  expect(desktop.calls(), "nobody asked for a conversation").toBe(0);
  expect((await desktop.heard()).microphones).toBe(0);
  await expect(desktop.page.locator("[data-voice-end]")).toHaveCount(0);
});

/** The same tab again, the way a browser duplicates one: what the tab keeps for itself comes along. */
async function duplicate({ context, page }: Screen): Promise<Page> {
  const [copy] = await Promise.all([context.waitForEvent("page"), page.evaluate(() => void window.open(window.location.href))]);
  await expect(composer(copy)).toBeVisible({ timeout: 20_000 });
  const id = (of: Page): Promise<string | null> => of.evaluate(() => sessionStorage.getItem("clarkcant.workspace.client"));
  expect(await id(copy), "the copy took the first tab's id along").toBe(await id(page));
  return copy;
}

test("a duplicated tab is a screen of its own, and asks before it takes the talk from the first", async ({ browser }) => {
  const home = await ownNode("duplicated");
  const desktop = await open(browser, home, "desktop");
  await send(desktop.page, SHORT);
  await expect(desktop.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  await desktop.page.locator("button[data-voice-open='true']").click();
  await expect(desktop.page.locator("[data-voice-end]")).toBeVisible();
  const copy = await duplicate(desktop);
  await copy.locator("button[data-voice-open='true']").click();
  await expect(copy.locator("[data-screens-notice='asking']")).toBeVisible();
  expect(desktop.calls(), "one microphone").toBe(1);
});

test("a file still on its way does not open the microphone again on the phone the talk has left", async ({ browser }) => {
  const home = await ownNode("late file");
  const desktop = await open(browser, home, "desktop");
  await send(desktop.page, SHORT);
  await expect(desktop.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  const phone = await open(browser, home, "phone");
  let arrive = (): void => undefined;
  const slow = new Promise<void>((resolve) => (arrive = resolve));
  await phone.page.route("**/attachments", async (route) => {
    await slow;
    await route.continue();
  });
  await phone.page.locator("[data-attachment-input]").setInputFiles({ name: "quan-ca-phe.png", mimeType: "image/png", buffer: photo() });
  await phone.page.locator("[data-transfer-upload]").tap();
  await phone.page.locator("button[data-voice-open='true']").tap();
  await expect(phone.page.locator("[data-voice-end]")).toBeVisible();
  await phone.page.locator("[data-tray-talk]").tap();

  // Back at the desk, which hears of the phone as it comes to the front.
  await desktop.look(true);
  await desktop.page.waitForTimeout(1_000);
  await desktop.page.locator("button[data-voice-open='true']").click();
  await desktop.page.locator("[data-screens-notice='asking'] [data-screens-here]").click();
  await expect(phone.page.locator("[data-screens-notice='moved']")).toBeVisible({ timeout: 15_000 });
  await expect(desktop.page.locator("[data-voice-end]")).toBeVisible({ timeout: 15_000 });
  const before = phone.calls();
  const stored = phone.page.waitForResponse((response) => new URL(response.url()).pathname === "/attachments");
  arrive();
  await stored;
  await phone.page.waitForTimeout(3_000);
  expect(phone.calls(), "nobody pressed anything on the phone").toBe(before);
  await expect(phone.page.locator("[data-voice-end]")).toHaveCount(0);
  await expect(desktop.page.locator("[data-voice-end]"), "the desktop was not cut off").toBeVisible();
});

test("a notice nobody is there to see is shown on one screen", async ({ browser }) => {
  const home = await ownNode("telling");
  const groups = { waitingApprovals: true, backgroundResults: true, updates: true, otherDevices: true };
  await api("PUT", "/preferences/inbox.notifications", { value: { groups, os: false, web: true, quietHours: { enabled: false, start: "22:00", end: "07:00" } } });
  const all = [await open(browser, home, "desktop"), await open(browser, home, "desktop"), await open(browser, home, "phone")];
  for (const screen of all) await screen.look(false);
  await send(all[0]!.page, "chạy lệnh thử");
  const shown = async (): Promise<number> => (await Promise.all(all.map((screen) => screen.heard()))).reduce((sum, { notices }) => sum + notices.length, 0);
  await expect.poll(shown, { timeout: 30_000 }).toBe(1);
  await all[0]!.page.waitForTimeout(12_000);
  expect(await shown()).toBe(1);
});

test("a question answered on the phone is not told on the desktop once the phone is put away", async ({ browser }) => {
  const home = await ownNode("answered");
  const groups = { waitingApprovals: true, backgroundResults: false, updates: false, otherDevices: false };
  await api("PUT", "/preferences/inbox.notifications", { value: { groups, os: false, web: true, quietHours: { enabled: false, start: "22:00", end: "07:00" } } });
  const desktop = await open(browser, home, "desktop");
  // A phone's browser shows no notice of its own, so one that is left to nobody else is the desktop's.
  const phone = await open(browser, home, "phone", { userAgent: "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36" });
  await desktop.look(false);
  await send(phone.page, "chạy lệnh thử");
  const card = phone.page.locator("[data-host-card='approval']");
  await expect(card).toBeVisible();
  // Longer than the desktop takes to look at the inbox: it has seen this, and left it to the phone, where the person is.
  await desktop.page.waitForTimeout(7_000);
  await card.locator("[data-deny]").tap();
  await expect(card.locator("[data-approval-decision]")).toHaveAttribute("data-approval-decision", "denied", { timeout: 15_000 });
  await phone.look(false);
  await desktop.page.waitForTimeout(20_000);
  expect((await desktop.heard()).notices, "it is not waiting for anybody any more").toEqual([]);
});

test("a question the phone does not have in full cannot be approved there, says why, and can be where it is whole", async ({ browser }) => {
  const home = await ownNode("asking");
  const desktop = await open(browser, home, "desktop");
  await send(desktop.page, "chạy lệnh thử dài");
  await expect(desktop.page.locator("[data-host-card='approval']")).toBeVisible();

  const phone = await open(browser, home, "phone", { colorScheme: "dark" });
  await canvasMark(phone.page).tap();
  const waiting = phone.page.locator("[data-phone-waiting]");
  await expect(waiting).toHaveCount(1);
  await expect(waiting).toContainText("Chưa đủ để duyệt");
  await shoot(phone.page, "phone-waiting");
  // A question gets no number, and being told that nothing is there would be untrue.
  await send(phone.page, "đánh số lên");
  await expect(phone.page.getByText("Công việc và câu hỏi trong danh sách này không đánh số được")).toBeVisible();
  await shoot(phone.page, "phone-no-numbers");
  await waiting.locator("button").tap();
  const inbox = phone.page.getByRole("dialog");
  await expect(inbox.locator("[data-held-back='true']")).toContainText("Ở đây chưa có toàn bộ lệnh");
  await expect(inbox.getByRole("button", { name: /^Duyệt|^Cho phép|^Chạy/u })).toHaveCount(0);
  await shoot(phone.page, "phone-held-back");

  // The conversation has the whole command, so there it can be read to its end and decided.
  await inbox.locator("[data-inbox-open-conversation]").first().tap();
  const card = phone.page.locator("[data-host-card='approval']");
  await expect(card).toContainText("bao-cao/thang-130.csv");
  const cut = await card.locator("pre").evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth || one.scrollHeight > one.clientHeight).length);
  expect(cut, "nothing of it is off to the side or in a box that has to be scrolled").toBe(0);
  const order = await card.evaluate((element) => {
    const command = element.querySelector("pre")!.getBoundingClientRect();
    return element.querySelector("[data-approve]")!.getBoundingClientRect().top >= command.bottom;
  });
  expect(order, "the answer comes after the whole command").toBe(true);
  await card.locator("[data-approve]").scrollIntoViewIfNeeded();
  await shoot(phone.page, "phone-whole");
  await card.locator("[data-deny]").tap();
  await expect(card.locator("[data-approval-decision]")).toHaveAttribute("data-approval-decision", "denied", { timeout: 15_000 });

  // One the phone does have whole is approved from the list, once, and the desktop sees that it was.
  await send(phone.page, "chạy lệnh thử");
  await expect(phone.page.locator("[data-host-card='approval']")).toHaveCount(2);
  await canvasMark(phone.page).tap();
  await expect(waiting).toContainText("Xem");
  await waiting.locator("button").tap();
  await inbox.locator("[data-inbox-approve]").tap();
  await expect(waiting).toHaveCount(0, { timeout: 20_000 });
  const { waiting: left } = await api<{ waiting: unknown[] }>("GET", "/inbox");
  expect(left, "answered once, for every screen").toEqual([]);
  await expect(desktop.page.locator(".cc-scroll")).toContainText("fixture ran", { timeout: 20_000 });
});

test("a command to approve is there to its end, and the header within reach, on the narrowest phone and beside a tablet's canvas", async ({ browser }) => {
  const home = await ownNode("narrow");
  await putNotes(api, ["sitem_plan", "Kế hoạch", 0]);
  const sizes = [["phone", { width: 360, height: 640 }], ["tablet", { width: 1024, height: 768 }]] as const;
  for (const [kind, viewport] of sizes) {
    // English says that something waits in the most letters.
    const { page, context } = await open(browser, home, kind, { viewport, screen: viewport, locale: "en-US" });
    await page.evaluate(() => localStorage.setItem("cc.locale", "en"));
    await page.reload();
    await send(page, "chạy lệnh thử");
    const card = page.locator("[data-host-card='approval']").last();
    await expect(card.locator("[data-approve]")).toBeVisible();
    await expect(page.locator("[data-inbox-mark='waiting']")).toContainText("waiting", { timeout: 30_000 });
    if (kind === "tablet") {
      await canvasMark(page).tap();
      await expect(page.locator("[data-canvas-open='beside']")).toBeVisible();
    }
    const off = await page.locator(".cc-header button").evaluateAll((all) => all.filter((one) => one.getBoundingClientRect().right > innerWidth).map((one) => one.getAttribute("aria-label")));
    expect(off, `${kind}: every button of the header is on the screen`).toEqual([]);
    const cut = await card.locator("pre").evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth).length);
    expect(cut, `${kind}: nothing of the command is off to the side of its answer`).toBe(0);
    await shoot(page, `narrow-${kind}`);
    await context.close();
  }
});

test("what a finger presses on the narrowest phone is a finger wide", async ({ browser }) => {
  const home = await ownNode("fingers");
  const { page } = await open(browser, home, "phone", { viewport: { width: 360, height: 640 }, screen: { width: 360, height: 640 } });
  const tooSmall = (buttons: Locator): Promise<string[]> =>
    buttons.evaluateAll((all) =>
      all
        // As laid out: a card still growing in as it appears is not a small one.
        .map((one) => ({ name: one.getAttribute("aria-label") ?? one.textContent ?? "", wide: (one as HTMLElement).offsetWidth, high: (one as HTMLElement).offsetHeight }))
        .filter(({ wide, high }) => wide > 0 && (wide < 44 || high < 44))
        .map(({ name, wide, high }) => `${name.trim()} ${String(wide)}x${String(high)}`),
    );
  await expect(page.locator("[data-inbox-mark='empty']")).toBeVisible();
  expect(await tooSmall(page.locator(".cc-header button")), "the header").toEqual([]);

  await send(page, "chạy lệnh thử");
  await expect(page.locator("[data-host-card='approval'] [data-approve]").last()).toBeVisible();
  await expect(page.locator("[data-inbox-mark='waiting']")).toBeVisible({ timeout: 30_000 });
  expect(await tooSmall(page.locator(".cc-header button")), "the header while something waits").toEqual([]);
  expect(await tooSmall(page.locator("[data-role='assistant'] :is(summary, button)")), "an answer").toEqual([]);

  await composer(page).fill("/");
  await expect(page.locator("[data-reference-option]").first()).toBeVisible();
  expect(await tooSmall(page.locator("[data-reference-option]")), "what is offered while typing").toEqual([]);
  await composer(page).fill("");

  await page.locator(".cc-header [data-settings]").tap();
  await page.getByRole("tab").nth(1).tap();
  await expect(page.locator("[data-model-save]")).toBeVisible();
  expect(await tooSmall(page.locator("[role='tabpanel'] :is(button, summary)")), "a settings tab").toEqual([]);
});

test("on its side the phone keeps the line being written, and what Clark says while listening, on the screen", async ({ browser }) => {
  const home = await ownNode("sideways");
  const { page } = await open(browser, home, "phone");
  const below = (locator: Locator): Promise<number> => locator.evaluate((one) => Math.round(one.getBoundingClientRect().bottom - innerHeight));

  await send(page, SHORT);
  await expect(page.locator("[data-role='assistant']").last()).toContainText(TALK);
  await composer(page).fill(["một", "hai", "ba", "bốn", "năm", "sáu"].join("\n"));
  // What is left above an open keyboard.
  await page.setViewportSize({ width: 740, height: 170 });
  await expect.poll(() => below(composer(page)), { message: "the message box" }).toBeLessThanOrEqual(0);
  await composer(page).fill("");

  await page.setViewportSize({ width: 740, height: 360 });
  await page.locator("button[data-voice-open='true']").tap();
  await openVoiceScreen(page);
  const headline = page.locator(".cc-voice-headline");
  await expect(headline).toBeVisible({ timeout: 20_000 });
  const [words, controls] = await Promise.all([headline.boundingBox(), page.locator("[data-voice-end]").boundingBox()]);
  expect((words?.y ?? 0) + (words?.height ?? 0), "the words stand above the buttons").toBeLessThanOrEqual(controls?.y ?? 0);
  expect(await below(page.locator("[data-voice-end]")), "the button that ends it").toBeLessThanOrEqual(0);
});

test("a notch and a home bar cover nothing, and take their own room once", async ({ browser }) => {
  const home = await ownNode("notch");
  const { page } = await open(browser, home, "phone");
  // Without this a phone keeps the page away from its edges by itself, and says it takes nothing from them.
  await expect(page.locator("meta[name='viewport']")).toHaveAttribute("content", /viewport-fit=cover/u);
  await send(page, SHORT);
  await expect(page.locator("[data-role='assistant']").last()).toContainText(TALK);

  type Edges = Record<"top" | "right" | "bottom" | "left", number>;
  const nothing: Edges = { top: 0, right: 0, bottom: 0, left: 0 };
  const phone = await page.context().newCDPSession(page);
  const takes = (insets: Edges): Promise<unknown> => phone.send("Emulation.setSafeAreaInsetsOverride", { insets });
  /** How far what stands on this surface is from each edge of the screen. */
  const room = (of: string): Promise<Edges> =>
    page.locator(of).evaluateAll((all) => {
      const boxes = all.map((one) => one.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
      const nearest = (distances: number[]): number => Math.round(Math.min(...distances));
      return {
        top: nearest(boxes.map((box) => box.top)), right: nearest(boxes.map((box) => innerWidth - box.right)),
        bottom: nearest(boxes.map((box) => innerHeight - box.bottom)), left: nearest(boxes.map((box) => box.left)),
      };
    });

  const surfaces = [
    { name: "conversation", of: ".cc-header button, .cc-composer", open: async () => undefined, close: async () => undefined },
    { name: "work", of: ".cc-phone-head :is(h2, button), .cc-composer", open: () => canvasMark(page).tap(), close: () => canvasMark(page).tap() },
    {
      name: "settings", of: ".cc-modal-head h2, .cc-modal-done",
      open: () => page.locator(".cc-header [data-settings]").tap(), close: () => page.locator(".cc-modal-done").tap(),
    },
    // On the stage talking starts as a small bar, a surface of its own ahead of the voice screen it opens.
    ...(STAGE_RUN
      ? [{
          name: "voice bar", of: ".cc-voice-scrim[data-voice-collapsed='true'] .cc-voice-controls button",
          open: () => page.locator("button[data-voice-open='true']").tap(), close: () => page.locator("[data-voice-end]").tap(),
        }]
      : []),
    {
      name: "voice", of: ".cc-voice-head *, .cc-voice-controls button",
      open: async () => {
        await page.locator("button[data-voice-open='true']").tap();
        await openVoiceScreen(page);
      },
      close: () => page.locator("[data-voice-end]").tap(),
    },
  ];
  for (const [held, size, taken] of [
    ["upright", PHONE, { top: 47, right: 0, bottom: 34, left: 0 }],
    ["sideways", { width: PHONE.height, height: PHONE.width }, { top: 0, right: 47, bottom: 21, left: 47 }],
  ] as const) {
    await page.setViewportSize(size);
    for (const surface of surfaces) {
      await surface.open();
      await expect(page.locator(surface.of).first()).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(500);
      const plain = await room(surface.of);
      await takes(taken);
      await page.waitForTimeout(300);
      const kept = await room(surface.of);
      await shoot(page, `notch-${held}-${surface.name}`);
      for (const edge of ["top", "right", "bottom", "left"] as const) {
        const what = `${surface.name}, ${held}, ${edge}: ${String(plain[edge])} without, ${String(kept[edge])} with ${String(taken[edge])} taken`;
        expect(kept[edge], what).toBeGreaterThanOrEqual(taken[edge]);
        expect(kept[edge], what).toBeLessThanOrEqual(plain[edge] + taken[edge] + 1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${surface.name}, ${held}: no scrolling sideways`).toBeLessThanOrEqual(0);
      await takes(nothing);
      await surface.close();
    }
  }
});

test("with the node away the phone shows what it last saw and how old it is, and checks words written there before it sends them", async ({ browser }) => {
  const home = await ownNode("away");
  await putNotes(api, ["sitem_plan", "Kế hoạch mở quán", 0], ["sitem_menu", "Thực đơn", 360]);
  const phone = await open(browser, home, "phone", { colorScheme: "dark" });
  await send(phone.page, "chạy lệnh thử");
  await expect(phone.page.locator("[data-host-card='approval']")).toBeVisible();
  await canvasMark(phone.page).tap();
  await expect(phone.page.locator("[data-phone-thing]")).toHaveCount(2);
  await expect(phone.page.locator("[data-phone-waiting]")).toHaveCount(1);
  for (const id of ["sitem_plan", "sitem_menu"]) await expect(phone.page.locator(`[data-phone-thing="${id}"]`)).toBeVisible();

  await phone.context.setOffline(true);
  const away = phone.page.locator("[data-phone-away]");
  await expect(away).toBeVisible({ timeout: 15_000 });
  await expect(away).toContainText("lần cuối");
  await expect(phone.page.locator("[data-phone-waiting] button"), "nothing is decided on what may have changed").toBeDisabled();
  await phone.page.locator("[data-phone-thing='sitem_plan'] button").first().tap();
  await noteOf(phone.page, "sitem_plan").fill("viết trên điện thoại khi mất mạng");
  await shoot(phone.page, "phone-away");

  // Meanwhile the same note is written on another screen, and a different one is not touched by anybody.
  const { sceneId, cursor } = await sceneNow(api);
  await api("POST", `/workspace/scenes/${sceneId}/commands`, {
    v: 1, clientId: "client_other", after: cursor, commands: [{ v: 1, commandId: "cmd_meanwhile", base: cursor, type: "note.edit", itemId: "sitem_plan", note: "viết trên máy tính cùng lúc" }],
  });
  expect(await keptText(phone.page), "it waits in this browser").toContain("viết trên điện thoại khi mất mạng");

  await phone.context.setOffline(false);
  await expect(away).toHaveCount(0, { timeout: 20_000 });
  const review = phone.page.locator("[data-canvas-review]");
  await phone.page.locator("[data-phone-thing='sitem_plan'] button").first().tap();
  await expect(review).toBeVisible({ timeout: 15_000 });
  const now = await sceneNow(api);
  expect(now.items.find(({ itemId }) => itemId === "sitem_plan")?.note, "the newer words stand").toBe("viết trên máy tính cùng lúc");
  await review.tap();
  const dialog = phone.page.getByRole("dialog");
  await expect(dialog).toContainText("viết trên máy tính cùng lúc");
  await expect(dialog).toContainText("viết trên điện thoại khi mất mạng");
  await shoot(phone.page, "phone-both-kept");

  // Loaded again while the node does not answer, the page has the copy to read and nothing to press in it.
  await phone.page.route("**/web-session", (route) => route.abort());
  await phone.page.reload();
  const copy = phone.page.locator("[data-kept-copy]");
  await expect(copy).toContainText("Kế hoạch mở quán", { timeout: 15_000 });
  await expect(copy.locator("[data-kept-waiting='1']")).toBeVisible();
  await expect(copy.locator("button, a, input, textarea")).toHaveCount(0);
  await expect(copy, "a command line is not kept").not.toContainText("process.stdout");
  await shoot(phone.page, "phone-copy");
  await phone.page.unroute("**/web-session");
  await expect(composer(phone.page)).toBeVisible({ timeout: 30_000 });
});

test("a phone shut out while it was away forgets what it kept and shows the sign-in page", async ({ browser }) => {
  const home = await ownNode("revoked");
  await putNotes(api, ["sitem_plan", "Kế hoạch bí mật", 0]);
  const phone = await open(browser, home, "phone");
  await send(phone.page, SHORT);
  await expect(phone.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  await composer(phone.page).fill("tin nhắn viết dở");
  await canvasMark(phone.page).tap();
  await phone.page.locator("[data-phone-thing] button").first().tap();
  await expect.poll(() => keptText(phone.page)).toContain("Kế hoạch bí mật");
  expect(await keptText(phone.page), "nothing that lets anybody in is kept").not.toContain(home.localToken);
  await phone.context.setOffline(true);
  await expect(phone.page.locator("[data-phone-away]")).toBeVisible({ timeout: 15_000 });
  await noteOf(phone.page, "sitem_plan").fill("lời viết khi mất mạng");

  await home.cli("web", "revoke", "--all");
  await phone.context.setOffline(false);
  await expect(phone.page.locator("[data-web-session-ended='revoked']")).toBeVisible({ timeout: 30_000 });
  await phone.page.waitForTimeout(600);
  await shoot(phone.page, "phone-shut-out");
  const left = await keptText(phone.page);
  for (const words of ["bí mật", "mất mạng", "viết dở", "clarkcant.kept", "clarkcant.canvas", "cc_conversation"]) expect(left).not.toContain(words);
  await expect(phone.page.locator("body")).not.toContainText("bí mật");
  await phone.page.reload();
  await expect(phone.page.locator("[data-sign-in-code]")).toBeVisible();
  await expect(phone.page.locator("body")).not.toContainText("bí mật");
});

test("signing out in one tab leaves nothing in the browser's other tab either", async ({ browser }) => {
  const home = await ownNode("two tabs");
  await putNotes(api, ["sitem_plan", "Kế hoạch bí mật", 0]);
  const first = await open(browser, home, "desktop");
  await send(first.page, SHORT);
  await expect(first.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  const second = await duplicate(first);
  await composer(second).fill("tin nhắn viết dở ở thẻ kia");
  await expect.poll(() => keptText(second)).toContain("viết dở");
  await send(first.page, "/settings devices");
  await first.page.locator("[data-browser-sign-out]").click();
  for (const page of [first.page, second]) await expect(page.locator("[data-sign-in-code]")).toBeVisible({ timeout: 30_000 });
  await second.waitForTimeout(600);
  for (const page of [first.page, second]) expect(await keptText(page)).not.toMatch(/bí mật|viết dở|cc_conversation|clarkcant\./u);
});

test("turning the phone, choosing with a finger, a refused microphone, speech cut off and a session that ran out each leave the work as it was", async ({ browser }) => {
  const home = await ownNode("interrupted");
  await putNotes(api, ["sitem_plan", "Kế hoạch mở quán", 0], ["sitem_menu", "Thực đơn", 360]);
  const phone = await open(browser, home, "phone");
  await send(phone.page, SHORT);
  await expect(phone.page.locator("[data-role='assistant']").last()).toContainText(TALK);
  await composer(phone.page).fill("tin nhắn viết dở");
  const kept = async (): Promise<void> => {
    await expect(composer(phone.page)).toHaveValue("tin nhắn viết dở");
    expect((await api<{ scene: { items: unknown[]; conflicts: unknown[] } }>("GET", "/workspace")).scene).toMatchObject({ conflicts: [] });
    await expect(phone.page.locator("[data-role='user']")).toHaveCount(1);
  };

  await test.step("turned on its side and back, in the middle of a note", async () => {
    await canvasMark(phone.page).tap();
    await phone.page.locator("[data-phone-thing='sitem_plan'] button").first().tap();
    await noteOf(phone.page, "sitem_plan").fill("giữa chừng một ghi chú");
    await phone.page.setViewportSize({ width: PHONE.height, height: PHONE.width });
    await expect(work(phone.page)).toBeVisible();
    await expect(noteOf(phone.page, "sitem_plan")).toHaveValue("giữa chừng một ghi chú");
    await shoot(phone.page, "phone-landscape");
    await phone.page.setViewportSize(PHONE);
    await expect(noteOf(phone.page, "sitem_plan")).toHaveValue("giữa chừng một ghi chú");
    await kept();
  });

  await test.step("a finger chooses on the tablet, and only there", async () => {
    const tablet = await open(browser, home, "tablet");
    await canvasMark(tablet.page).tap();
    const head = tablet.page.locator("[data-canvas-item='sitem_menu'] [data-canvas-grip]").first();
    await head.tap();
    await expect(tablet.page.locator("[data-canvas-item='sitem_menu']")).toHaveAttribute("data-chosen", "true");
    await tablet.page.setViewportSize({ width: TABLET.height, height: TABLET.width });
    await expect(tablet.page.locator(".cc-shell")).toHaveAttribute("data-canvas-open", "instead");
    await expect(tablet.page.locator("[data-canvas-item='sitem_menu']"), "turning it keeps the choice").toHaveAttribute("data-chosen", "true");
    await shoot(tablet.page, "tablet-portrait");
    await expect(noteOf(phone.page, "sitem_plan"), "the phone goes on with its own note").toHaveValue("giữa chừng một ghi chú");
  });

  await test.step("the microphone is refused", async () => {
    await phone.page.locator("[data-phone-close]").tap();
    await phone.page.evaluate(() => {
      const media = navigator.mediaDevices as { getUserMedia: unknown; __real?: unknown };
      media.__real = media.getUserMedia;
      media.getUserMedia = () => Promise.reject(new DOMException("denied", "NotAllowedError"));
    });
    await phone.page.locator("button[data-voice-open='true']").tap();
    await expect(phone.page.locator("[data-voice-problem]")).toBeVisible({ timeout: 15_000 });
    await shoot(phone.page, "phone-microphone-refused");
    await phone.page.locator("[data-voice-end]").tap();
    await phone.page.evaluate(() => {
      const media = navigator.mediaDevices as { getUserMedia: unknown; __real?: unknown };
      media.getUserMedia = media.__real;
    });
    await kept();
  });

  await test.step("the connection drops while it speaks", async () => {
    await api("POST", "/voice-fixture/words", { words: SHORT });
    await phone.page.locator("button[data-voice-open='true']").tap();
    await expect.poll(async () => (await phone.heard()).voices, { timeout: 30_000 }).toBeGreaterThan(0);
    await phone.context.setOffline(true);
    await phone.page.waitForTimeout(1_000);
    await phone.context.setOffline(false);
    const end = phone.page.locator("[data-voice-end]");
    if (await end.isVisible()) await end.tap();
    await expect(end).toHaveCount(0);
    await expect(composer(phone.page)).toHaveValue("tin nhắn viết dở");
    // What was said is in the conversation once, whether or not the answer was heard to its end.
    const { conversations } = await api<{ conversations: { conversationId: string }[] }>("GET", "/conversations");
    const stored = async (): Promise<number> => (await api<{ messages: { role: string }[] }>("GET", `/conversations/${conversations[0]!.conversationId}/timeline`)).messages.filter(({ role }) => role === "user").length;
    expect(await stored()).toBeGreaterThan(1);
    await expect.poll(async () => (await phone.page.locator("[data-role='user']").count()) === (await stored()), { timeout: 20_000 }).toBe(true);
  });

  await test.step("the session runs out, and the person comes back", async () => {
    await home.advance(8 * DAY);
    await expect(phone.page.locator("[data-web-session-ended='expired']")).toBeVisible({ timeout: 30_000 });
    expect(await keptText(phone.page), "the copy is for somebody who is let in").not.toContain("clarkcant.kept");
    const { code } = (await home.cli("web", "code")) as { code: string };
    await phone.page.locator("[data-sign-in-code]").fill(code);
    await phone.page.locator("[data-sign-in-submit]").tap();
    await expect(composer(phone.page)).toHaveValue("tin nhắn viết dở", { timeout: 20_000 });
    expect((await sceneNow(api)).items.find(({ itemId }) => itemId === "sitem_plan")?.note).toBe("giữa chừng một ghi chú");
  });
});

test("a note written on the tablet while away joins a change made on the desktop, and two titles are both kept until one is chosen, once", async ({ browser }) => {
  const home = await ownNode("merging");
  await putNotes(api, ["sitem_plan", "Kế hoạch mở quán", 0]);
  const desktop = await open(browser, home, "desktop");
  const tablet = await open(browser, home, "tablet", { colorScheme: "dark" });
  const on = (screen: Screen) => screen.page.locator("[data-canvas-item='sitem_plan']");
  for (const { page } of [desktop, tablet]) await canvasMark(page).click();
  await expect(on(desktop)).toBeVisible();
  await expect(on(tablet)).toBeVisible();
  const rename = async (screen: Screen, title: string): Promise<void> => {
    await on(screen).locator("[data-canvas-more]").click();
    await screen.page.getByRole("menuitem", { name: "Đổi tên" }).click();
    const field = on(screen).getByRole("textbox", { name: "Đổi tên" });
    await field.fill(title);
    await field.press("Enter");
  };

  await tablet.context.setOffline(true);
  await noteOf(tablet.page, "sitem_plan").fill("viết trên máy tính bảng khi mất mạng");
  await tablet.page.locator("[data-canvas-tool='map']").click();
  await expect(tablet.page.locator("[data-canvas-problem='offline']")).toBeVisible({ timeout: 15_000 });
  await rename(tablet, "Tên đặt trên máy tính bảng");
  await shoot(tablet.page, "tablet-away");
  await rename(desktop, "Tên đặt trên máy tính");
  await on(desktop).locator("[data-canvas-more]").click();
  await desktop.page.getByRole("menuitem", { name: "Ghim tại chỗ" }).click();
  await expect.poll(async () => (await sceneNow(api)).items[0]).toMatchObject({ title: "Tên đặt trên máy tính", pinned: true });

  await tablet.context.setOffline(false);
  await expect.poll(async () => (await sceneNow(api)).items[0], { timeout: 20_000 }).toMatchObject({
    note: "viết trên máy tính bảng khi mất mạng", title: "Tên đặt trên máy tính", pinned: true,
  });
  expect((await sceneNow(api)).conflicts.map(({ field }) => field), "only the title was written twice").toEqual(["title"]);

  // Both screens offer the choice. It is made on the tablet, and the desktop has nothing left to choose.
  const review = (screen: Screen) => screen.page.locator("[data-canvas-review]");
  await expect(review(desktop)).toBeVisible({ timeout: 15_000 });
  await review(tablet).tap();
  const dialog = tablet.page.getByRole("dialog");
  await expect(dialog).toContainText("Tên đặt trên máy tính bảng");
  await expect(dialog.locator("[data-canvas-conflict]")).toHaveCount(1);
  await shoot(tablet.page, "tablet-two-titles");
  await dialog.locator("[data-conflict-choice='draft']").tap();
  await expect(dialog.locator("[data-canvas-conflict]")).toHaveCount(0);
  await expect(review(desktop)).toHaveCount(0, { timeout: 15_000 });
  await expect(on(desktop)).toContainText("Tên đặt trên máy tính bảng");
  await expect(noteOf(desktop.page, "sitem_plan")).toHaveValue("viết trên máy tính bảng khi mất mạng");
  expect(await sceneNow(api)).toMatchObject({ conflicts: [], items: [{ title: "Tên đặt trên máy tính bảng", pinned: true }] });
});

/** The project the node comes with, made into the Git project a README draft starts from. */
function startProject({ dataDir }: OwnNode): void {
  const found = readdirSync(dataDir, { recursive: true, encoding: "utf8" }).find((path) => /(?:^|[\\/])demo-app$/u.test(path));
  if (found === undefined) throw new Error("the node has no demo project");
  const cwd = join(dataDir, found);
  writeFileSync(join(cwd, "README.md"), "# demo-app\n\nMột dự án mẫu.\n");
  const who = ["-c", "user.name=Example", "-c", "user.email=example@example.invalid", "-c", "commit.gpgsign=false"];
  for (const does of [["init", "--initial-branch=main"], ["add", "."], ["commit", "-m", "Start"]]) execFileSync("git", [...who, ...does], { cwd, stdio: "pipe", ...ORDINARY_USER });
}

/** Two halves, so it is seen that the picture is this one. One of a single colour is refused, as nothing to show. */
const HALVES = [[30, 90, 160, 255], [240, 200, 60, 255]] as const;
const PHOTO = { width: 48, height: 32 } as const;
const photo = (): Buffer => {
  const pixels = new Uint8Array(PHOTO.width * PHOTO.height * 4);
  for (let at = 0; at < pixels.length / 4; at += 1) pixels.set(HALVES[at % PHOTO.width < PHOTO.width / 2 ? 0 : 1], at * 4);
  return rgbaPng(PHOTO.width, PHOTO.height, pixels);
};

/** Pick a photo on the phone, ask for it in a README, and leave the desktop on the same conversation. */
async function photoFromPhone(browser: Browser): Promise<{ desktop: Page; phone: Screen; before: unknown; allowed: () => Promise<unknown> }> {
  // The draft decodes each image in a sandboxed browser of its own, which root cannot start.
  const home = await ownNode("photo", { CC_SESSION_FIXTURE: "0" }, ORDINARY_USER);
  startProject(home);
  const { page: desktop } = await open(browser, home, "desktop");
  await send(desktop, SHORT);
  await expect(desktop.locator("[data-role='assistant']").last()).toContainText(TALK, { timeout: 20_000 });
  const allowed = (): Promise<unknown> => api("GET", "/preferences");
  const before = await allowed();

  const phone = await open(browser, home, "phone");
  await phone.page.locator("[data-attachment-input]").setInputFiles({ name: "quan-ca-phe.png", mimeType: "image/png", buffer: photo() });
  await expect(phone.page.locator("[data-attachment-chip]")).toBeVisible();
  await shoot(phone.page, "phone-photo");
  await send(phone.page, "Thêm ảnh này vào README của demo-app");
  const upload = phone.page.locator("[data-transfer-upload]");
  if (await upload.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await upload.tap();
    await expect(phone.page.locator("[data-attachment-chip]")).toHaveAttribute("data-attachment-state", "ready");
    await composer(phone.page).press("Enter");
  }
  return { desktop, phone, before, allowed };
}

test("a photo picked on the phone becomes the image of a README draft the desktop shows, and lets the phone do nothing more", async ({ browser }) => {
  const { desktop, phone, before, allowed } = await photoFromPhone(browser);
  // It is the desktop that says it: the draft is of that photo, and the photo came with the phone's own message.
  await expect(desktop.locator("[data-role='assistant']").filter({ hasText: "Đã xếp hàng tạo bản nháp README cho demo-app với 1 ảnh" })).toBeVisible({ timeout: 30_000 });
  await expect(desktop.locator("[data-role='user']").last()).toContainText("quan-ca-phe.png");
  expect(await allowed(), "sending a photo allows nothing new").toEqual(before);
  expect(await phone.heard()).toEqual({ microphones: 0, voices: 0, notices: [] });
  expect(await phone.page.evaluate(() => "clarkcant" in window), "the desktop's own bridge is not in it").toBe(false);
});

test("the desktop's README preview shows the photo that was picked on the phone", async ({ browser }) => {
  const { desktop } = await photoFromPhone(browser);
  const review = desktop.locator("[data-readme-review]");
  await expect(review, "the draft is made").toBeVisible({ timeout: 60_000 });
  await review.click();
  await desktop.locator("[data-readme-preview]").click();
  const shown = desktop.locator(".cc-readme-preview img");
  await expect(shown).toHaveCount(1);
  await expect(shown).toBeVisible({ timeout: 40_000 });
  const seen = await shown.evaluate((image: HTMLImageElement) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: image.naturalWidth, height: image.naturalHeight });
    const drawn = canvas.getContext("2d")!;
    drawn.drawImage(image, 0, 0);
    return { width: canvas.width, height: canvas.height, halves: [2, canvas.width - 3].map((x) => [...drawn.getImageData(x, 2, 1, 1).data]) };
  });
  expect(seen, "it is the photo from the phone").toEqual({ ...PHOTO, halves: HALVES });
  await shoot(desktop, "desktop-readme");
});

/** A picture of 1200 by 800, red on its left half and blue on its right, as base64. */
const twoHalves = (page: Page, mime: "image/jpeg" | "image/png"): Promise<string> =>
  page.evaluate((type) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 1200, height: 800 });
    const context = canvas.getContext("2d")!;
    for (const [at, color] of ["rgb(200, 40, 30)", "rgb(30, 60, 200)"].entries()) {
      context.fillStyle = color;
      context.fillRect(at * 600, 0, 600, 800);
    }
    return canvas.toDataURL(type).split(",")[1]!;
  }, mime);

test("on the phone the camera is one tap away and asks this page for nothing, and on a desktop there is only the file button", async ({ browser }) => {
  const home = await ownNode("camera");
  const phone = await open(browser, home, "phone");
  const { page } = phone;
  const camera = page.getByRole("button", { name: "Chụp ảnh" });
  const asked = page.waitForEvent("filechooser");
  await camera.tap();
  const chooser = await asked;
  expect(await chooser.element().evaluate((input: HTMLInputElement) => [input.accept, input.getAttribute("capture"), input.multiple])).toEqual(["image/*", "environment", false]);
  await chooser.setFiles({ name: "image.jpg", mimeType: "image/jpeg", buffer: Buffer.from(await twoHalves(page, "image/jpeg"), "base64") });
  const chip = page.locator("[data-attachment-chip='image.jpg']");
  await expect(chip, "it waits here like any other file").toHaveAttribute("data-attachment-state", "local");
  await expect(chip.locator("img")).toBeVisible();
  expect(await phone.heard()).toEqual({ microphones: 0, voices: 0, notices: [] });
  const field = async (): Promise<number> => (await composer(page).boundingBox())!.width;
  await shoot(page, "phone-camera");
  const beside = await field();
  await composer(page).fill("Đây là mặt tiền quán");
  await expect(camera, "the words being written need the room").toBeHidden();
  if (STAGE_RUN) {
    // The stage's drawer gives the field a line of its own, above the buttons: it has all the room before and after.
    const line = await composer(page).evaluate((one) => one.closest(".cc-composer")!.clientWidth);
    expect(beside, "the field has the composer's whole line").toBeGreaterThan(line - 40);
    expect(await field()).toBeGreaterThanOrEqual(beside);
  } else {
    expect(await field()).toBeGreaterThan(beside);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  const desktop = await open(browser, home, "desktop");
  await expect(desktop.page.locator("[data-attachment-open]")).toBeVisible();
  await expect(desktop.page.locator("[data-attachment-camera]")).toHaveCount(0);
});

type Point = { x: number; y: number };
const middleOf = async (page: Page, selector: string): Promise<Point> => {
  const { x, y, width, height } = (await page.locator(selector).first().boundingBox())!;
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
};
/** One finger that does something else than tap: it goes somewhere, or it stays where it is. */
async function finger(page: Page, from: Point, { to = from, holdMs = 0 }: { to?: Point; holdMs?: number }): Promise<void> {
  const input = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: Point[]): Promise<unknown> => input.send("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [from]);
  if (holdMs > 0) await page.waitForTimeout(holdMs);
  if (to !== from) for (let step = 1; step <= 8; step += 1) await touch("touchMove", [{ x: Math.round(from.x + ((to.x - from.x) * step) / 8), y: Math.round(from.y + ((to.y - from.y) * step) / 8) }]);
  await touch("touchEnd", []);
  await input.detach();
}
const grouped = async (): Promise<string[]> =>
  (await api<{ scene: { items: { itemId: string; groupId: string | null }[] } }>("GET", "/workspace")).scene.items.filter((item) => item.groupId !== null).map((item) => item.itemId).toSorted();

test("on the phone, what a finger taps while speaking is what is meant, and a scroll and a long press mean nothing", async ({ browser }) => {
  const home = await ownNode("phone pointing");
  const names = ["Ngân sách", "Thực đơn", "Ảnh quán", "Nhân sự", "Khai trương", "Giấy phép", "Nhà cung cấp", "Bảng hiệu", "Lịch thợ", "Vật tư", "Quảng cáo", "Khách mời"];
  await putNotes(api, ...names.map((name, at) => [`sitem_p${String(at)}`, name, (at % 4) * 300, Math.floor(at / 4) * 220] as const));
  const { page } = await open(browser, home, "phone");
  await canvasMark(page).tap();
  await expect(page.locator("[data-phone-thing]")).toHaveCount(names.length);
  const row = (id: string): string => `[data-phone-thing="${id}"] button`;
  const top = async (): Promise<number> => (await page.locator("[data-phone-thing='sitem_p2']").boundingBox())!.y;

  await speak({ node: home, page, api }, "gom hai cái này", 7);
  await expect(page.locator("[data-phone-thing='sitem_p2']"), "the list is there to point at while the microphone is on").toBeInViewport();
  const from = await middleOf(page, row("sitem_p2"));
  const before = await top();
  await finger(page, from, { to: { x: from.x, y: from.y - 160 } });
  await expect.poll(async () => before - (await top()), { message: "that scrolled the list" }).toBeGreaterThan(40);
  await finger(page, await middleOf(page, row("sitem_p4")), { holdMs: 700 });
  // A press that soon after any scroll is taken for the finger that stops it. A row partly out of the list is brought in
  // first, and the press comes once the list has been still for as long as a hand takes.
  for (const id of ["sitem_p3", "sitem_p5"]) {
    await page.locator(row(id)).first().scrollIntoViewIfNeeded();
    await page.waitForTimeout(BETWEEN_PRESSES_MS);
    await page.locator(row(id)).first().tap();
  }
  await shoot(page, "phone-pointing");
  await expect.poll(grouped, { timeout: 20_000 }).toEqual(["sitem_p3", "sitem_p5"]);
  expect((await sceneNow(api)).items, "nothing else came of it").toHaveLength(names.length);
});

test("on the tablet, what a finger taps on the canvas while speaking is what is meant, and holding or dragging is not", async ({ browser }) => {
  const home = await ownNode("tablet pointing");
  await putNotes(api, ["sitem_budget", "Ngân sách", -300, -210], ["sitem_menu", "Thực đơn", 20, -210], ["sitem_photos", "Ảnh quán", -300, 30], ["sitem_staff", "Nhân sự", 20, 30]);
  const { page } = await open(browser, home, "tablet");
  await canvasMark(page).tap();
  await expect(page.locator("[data-canvas-item]")).toHaveCount(4);
  await expect(page.locator(".cc-canvas")).toHaveCSS("opacity", "1");
  await page.locator("[data-canvas-tool='overview']").tap();
  await speak({ node: home, page, api }, "gom hai cái này", 7);
  await expect(page.locator(".cc-voice-scrim"), "what is spoken about stays in sight").toHaveAttribute("data-voice-collapsed", "true");
  await finger(page, await middleOf(page, "[data-canvas-item='sitem_staff']"), { holdMs: 700 });
  const photos = await middleOf(page, "[data-canvas-item='sitem_photos']");
  await finger(page, photos, { to: { x: photos.x + 30, y: photos.y + 60 } });
  for (const id of ["sitem_budget", "sitem_menu"]) await page.locator(`[data-canvas-item="${id}"]`).tap({ position: { x: 60, y: 60 } });
  await shoot(page, "tablet-pointing");
  await expect.poll(grouped, { timeout: 20_000 }).toEqual(["sitem_budget", "sitem_menu"]);
});

test("on the tablet a part of a screenshot is cut out by finger, and of a photo by keyboard, before anything leaves it", async ({ browser }) => {
  const home = await ownNode("crop");
  const { page } = await open(browser, home, "tablet");
  const sent: { filename: string; contentBase64: string }[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/attachments") sent.push(request.postDataJSON() as (typeof sent)[number]);
  });
  // A screenshot the way a tablet saves one: with notes about itself, which the editor's own reader leaves to the browser.
  const plain = Buffer.from(await twoHalves(page, "image/png"), "base64");
  const notes = Buffer.concat([Buffer.from("eXIf"), Buffer.from("4d4d002a00000008000000000000", "hex")]);
  const [size, check] = [Buffer.alloc(4), Buffer.alloc(4)];
  size.writeUInt32BE(notes.length - 4);
  check.writeUInt32BE(crc32(notes));
  const screenshot = Buffer.concat([plain.subarray(0, 33), size, notes, check, plain.subarray(33)]);
  await page.locator("[data-attachment-input]").setInputFiles([
    { name: "man-hinh.png", mimeType: "image/png", buffer: screenshot },
    { name: "quan.jpg", mimeType: "image/jpeg", buffer: Buffer.from(await twoHalves(page, "image/jpeg"), "base64") },
  ]);
  const chip = (name: string) => page.locator(`[data-attachment-chip="${name}"]`);
  const editor = page.locator("[data-photo-editor]");
  const region = async (): Promise<number[]> => Promise.all(["x", "y", "width", "height"].map(async (side) => Number(await editor.locator(`[data-photo-region="${side}"]`).inputValue())));

  await chip("man-hinh.png").locator("[data-photo-edit]").tap();
  await expect(editor.locator("[data-photo-crop]"), "nothing is marked yet").toBeDisabled();
  const canvas = editor.locator("[data-photo-preview]");
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  const at = (x: number, y: number): Point => ({ x: Math.round(box.x + box.width * x), y: Math.round(box.y + box.height * y) });
  await finger(page, at(0.25, 0.25), { to: at(0.75, 0.75) });
  const marked = await region();
  for (const [index, about] of [300, 200, 600, 400].entries()) expect(Math.abs(marked[index]! - about)).toBeLessThan(8);
  await shoot(page, "tablet-crop");
  await editor.locator("[data-photo-crop]").tap();
  await expect(editor.getByRole("status").last()).toContainText("Đã đính kèm man-hinh-crop.png bên cạnh ảnh gốc");
  await page.keyboard.press("Escape");
  await expect(chip("man-hinh-crop.png").locator("[data-attachment-cut-from]")).toHaveText("cắt từ man-hinh.png");
  await expect(chip("man-hinh.png"), "the original is still there").toHaveAttribute("data-attachment-state", "local");

  // The same for the photo, without touching the glass.
  await chip("quan.jpg").locator("[data-photo-edit]").focus();
  await page.keyboard.press("Enter");
  await editor.locator("[data-photo-region='x']").focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("600");
  await page.keyboard.press("Enter");
  await expect.poll(region).toEqual([600, 0, 600, 800]);
  await editor.locator("[data-photo-crop]").focus();
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("status").last()).toContainText("quan-crop.png");
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-attachment-chip]")).toHaveCount(4);
  await shoot(page, "tablet-cropped");
  expect(sent, "all of that stayed on the tablet").toEqual([]);

  for (const name of ["man-hinh.png", "quan.jpg"]) await chip(name).locator("[data-attachment-remove]").tap();
  await page.locator("[data-transfer-upload]").tap();
  await expect(page.locator("[data-attachment-state='ready']")).toHaveCount(2, { timeout: 20_000 });
  expect(sent.map(({ filename }) => filename).toSorted(), "what was cut away was never sent").toEqual(["man-hinh-crop.png", "quan-crop.png"]);
  const pictures = await page.evaluate(async (files) => Promise.all(files.map(async ({ filename, contentBase64 }) => {
    const picture = await createImageBitmap(new Blob([Uint8Array.from(atob(contentBase64), (letter) => letter.charCodeAt(0))], { type: "image/png" }));
    const context = Object.assign(document.createElement("canvas"), { width: picture.width, height: picture.height }).getContext("2d")!;
    context.drawImage(picture, 0, 0);
    // Well inside the first color, where a photo's own compression has not mixed it with the one beside it.
    return { filename, size: [picture.width, picture.height], left: [...context.getImageData(40, 40, 1, 1).data] };
  })), sent);
  const [fromScreenshot, fromPhoto] = ["man-hinh-crop.png", "quan-crop.png"].map((name) => pictures.find(({ filename }) => filename === name)!);
  expect(fromScreenshot).toMatchObject({ size: marked.slice(2), left: [200, 40, 30, 255] });
  expect(fromPhoto!.size).toEqual([600, 800]);
  for (const [index, value] of [30, 60, 200].entries()) expect(Math.abs(fromPhoto!.left[index]! - value), "its blue half").toBeLessThan(12);
});
