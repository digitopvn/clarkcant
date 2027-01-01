import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";
import { closePageAfterEach } from "./close-page.ts";

closePageAfterEach();

/**
 * The Memory tab: what was remembered, where it came from, and removing it.
 *
 * The write goes through a turn: the fixture stands in for the agent and calls the same `remember` tool a model
 * calls, so this journey exercises the tool's own validation and redaction, the write, and the Memory tab reading it
 * back. What a fixture cannot prove is the provider's judgement - that a model would decide to call it - and that
 * stays an opt-in check behind a provider key.
 *
 * The deletion journey re-opens the tab afterwards on purpose. A row that vanished from the screen and came back on
 * the next read would look identical in a screenshot, and it is exactly the difference between a memory somebody
 * controls and one that is only hidden.
 *
 * The reading on its own uses a scripted reader (`fixture-memory.ts`): it picks sentences by a few words and always adds
 * one nobody said. So these journeys show the node's rules and what the screens say, never how well a model chooses.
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
  const path = join(DATA_DIR, "identity.json");
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") {
    throw new Error(`no local token in ${path}`);
  }
  return parsed.localToken;
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 15_000 });
}

/** Type a message and send it, through the same composer a person uses. */
async function say(page: Page, text: string): Promise<void> {
  await page.locator("textarea[aria-label='Nhập tin nhắn']").fill(text);
  await page.locator("[data-send='true']").click();
}

/** Open Settings on a named tab. */
async function openTab(page: Page, tab: string): Promise<void> {
  await page.locator("[data-settings='true']").click();
  await page.locator(`#cc-tab-${tab}`).click();
  await expect(page.locator(`#cc-tab-${tab}`)).toHaveAttribute("data-selected", "true");
}

test("a node that has remembered nothing says so", async ({ page }) => {
  mkdirSync(EVIDENCE, { recursive: true });
  // Pinned empty: this journey is about the empty state, and whether the shared database happens to hold
  // something from another test is not what it is testing.
  await page.route("**/memory", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ items: [], counts: { preference: 0, "project-fact": 0, decision: 0 } }),
    }),
  );
  await openApp(page);
  await openTab(page, "memory");

  await expect(page.locator("[data-memory-state='empty']")).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("[data-memory-state='empty']")).toContainText("Chưa có gì được ghi nhớ");
  await page.screenshot({ path: join(EVIDENCE, "memory-empty-light.png"), fullPage: false });
});

test("a remembered thing shows its source and its kind", async ({ page }) => {
  mkdirSync(EVIDENCE, { recursive: true });
  await openApp(page);
  await say(page, "nhớ rằng: người dùng thích câu trả lời ngắn, không lan man");

  await openTab(page, "memory");

  const row = page.locator("[data-memory-id]").filter({ hasText: "câu trả lời ngắn" }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  // The kind is the section the row sits in, not text inside the row, and the source is said in words rather
  // than left blank.
  await expect(page.locator("[data-memory-kind='preference']")).toBeVisible();
  await expect(page.locator("[data-memory-kind='preference']")).toContainText("Sở thích");
  await expect(row.locator("[data-memory-source]")).not.toBeEmpty();
  expect(await page.locator("[data-memory-count]").first().getAttribute("data-memory-count")).toBeTruthy();

  await page.screenshot({ path: join(EVIDENCE, "memory-populated-dark.png"), fullPage: false });
});

test("deleting a remembered thing removes it rather than hiding it", async ({ page }) => {
  await openApp(page);
  await say(page, "nhớ rằng: điều này sẽ bị xoá ngay sau đây");
  await openTab(page, "memory");

  const row = page.locator("[data-memory-id]").filter({ hasText: "sẽ bị xoá ngay sau đây" }).first();
  await expect(row).toBeVisible({ timeout: 20_000 });
  await row.locator("[data-memory-delete='true']").click();
  await expect(row).toHaveCount(0, { timeout: 20_000 });

  // Closes and re-opens the tab, which reads the node again. Something that came back here was hidden, not
  // deleted, and this is the only assertion that can tell the two apart.
  // Closes with Escape, the way a person closes a dialog. The gear is behind the dialog while it is open, so
  // clicking it is not something a person could do either - and a test that does it measures the overlay.
  await page.keyboard.press("Escape");
  await expect(page.locator("#cc-tab-memory")).toHaveCount(0);
  await openTab(page, "memory");
  await expect(page.locator("[data-memory-id]").filter({ hasText: "sẽ bị xoá ngay sau đây" })).toHaveCount(0, {
    timeout: 20_000,
  });
});

const authorized = (): { authorization: string } => ({ authorization: `Bearer ${token()}` });

/** The suite shares one node: what a journey turned on, kept or taught it is put back for the specs after it. */
async function putBack(request: APIRequestContext): Promise<void> {
  const headers = authorized();
  await request.put(`${GATEWAY}/preferences/memory.learning`, { headers, data: { value: { mode: "off", dailyTokens: 20_000 } } });
  const { items } = (await (await request.get(`${GATEWAY}/memory`, { headers })).json()) as { items: { memoryId: string; origin?: string }[] };
  for (const { memoryId, origin } of items) {
    if (origin === "learned" || origin === "written") await request.delete(`${GATEWAY}/memory/${memoryId}`, { headers });
  }
  const { names } = (await (await request.get(`${GATEWAY}/memory/names`, { headers })).json()) as { names: { nameId: string }[] };
  for (const { nameId } of names) await request.delete(`${GATEWAY}/memory/names/${nameId}`, { headers });
}

const notes = (page: Page, text: string): Locator => page.locator("[data-memory-id]").filter({ hasText: text });

/** Read as often as it takes to come to this sentence: earlier specs may have left the node more to read first. */
async function readUntilKept(page: Page, text: string): Promise<void> {
  const learning = page.locator("[data-memory-learning]");
  await expect(async () => {
    if ((await notes(page, text).count()) === 0) {
      await learning.locator("[data-memory-check='start']").click();
      await expect(learning).toHaveAttribute("data-memory-learning", "running", { timeout: 5_000 });
      await expect(learning).not.toHaveAttribute("data-memory-learning", "running", { timeout: 10_000 });
    }
    await expect(notes(page, text)).toHaveCount(1, { timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
}

test("the owner lets Clark read, sees what was kept and what was not, and can go back, change it and delete it for good", async ({ page, request }) => {
  test.setTimeout(150_000);
  mkdirSync(EVIDENCE, { recursive: true });
  const said = "Mình luôn đặt tên nhánh bằng tiếng Anh";
  try {
    await openApp(page);
    await say(page, `${said}.`);
    await expect(page.locator('.cc-row[data-role="user"]').filter({ hasText: said })).toBeVisible();
    await openTab(page, "memory");

    // Off is how it starts, and it is said rather than left to be guessed.
    const learning = page.locator("[data-memory-learning]");
    await expect(learning).toHaveAttribute("data-memory-learning", "off", { timeout: 20_000 });
    await expect(learning.locator("[data-memory-now]")).toHaveText("Đang tắt. Clark chỉ nhớ những gì bạn bảo nhớ.");
    await expect(learning.locator("[data-memory-check]")).toHaveCount(0);
    await learning.locator("[data-segment='on']").click();
    await readUntilKept(page, said);

    // The person's own sentence, with where they said it; what the reader made up is not kept, and the tab says so.
    const kept = notes(page, said);
    await expect(kept.locator("[data-memory-source]")).toContainText("bạn nói trong");
    await expect(learning.locator("[data-memory-pass='applied']")).toContainText("Tốn khoảng");
    await learning.locator("[data-memory-left] > summary").click();
    await expect(learning.locator("[data-memory-left-reason='not-said']")).toContainText("Mô hình đề xuất một điều bạn không hề nói.");
    await page.screenshot({ path: join(EVIDENCE, "memory-learning.png") });

    // Back to before it was read, and forward again.
    await page.locator("[data-memory-versions] > summary").click();
    const before = page.locator("[data-memory-version]").filter({ hasText: "trước khi thay đổi" }).first().locator("[data-memory-restore]");
    await before.press("Enter");
    await expect(kept).toHaveCount(0);
    await expect(page.locator("[data-memory-notice='versions']")).toContainText("Đã quay lại như lúc");
    // There is nothing left to go back to on that row, so its button is gone and what happened has the focus.
    await expect(before).toHaveCount(0);
    await expect(page.locator("[data-memory-notice='versions']")).toBeFocused();
    const read = page.locator("[data-memory-version]").filter({ hasText: "sau khi Clark đọc" }).first();
    await read.locator("[data-memory-restore]").click();
    await expect(kept).toHaveCount(1);

    // By keyboard: Escape gives up the form and nothing else, and focus stays where the person was.
    const edit = kept.locator("[data-memory-edit]");
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("[data-memory-form='note'] textarea")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-memory-form]")).toHaveCount(0);
    await expect(edit).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Đặt tên nhánh bằng tiếng Anh, viết thường");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    const changed = notes(page, "tiếng Anh, viết thường");
    await expect(changed).toHaveCount(1);
    await expect(changed.locator("[data-memory-source]")).toContainText("bạn tự viết");
    await expect(changed.locator("[data-memory-edit]")).toBeFocused();

    // Undone, it reads as it was said; how it read in between is still there, and can be used again.
    const notice = page.locator("[data-memory-notice='notes']");
    await expect(notice).toContainText("Đã sửa thành “Đặt tên nhánh bằng tiếng Anh, viết thường”.");
    await page.locator("[data-memory-undo='notes']").press("Enter");
    await expect(kept).toHaveCount(1);
    await expect(changed).toHaveCount(0);
    const earlier = kept.locator("[data-memory-earlier]");
    await expect(earlier.locator("summary")).toHaveText("Trước đây (2)");
    await earlier.locator("summary").click();
    await expect(earlier.locator("[data-memory-revision='1']")).toContainText("lúc mới nhớ");
    await expect(earlier.locator("[data-memory-revision='2']")).toContainText("bạn đã sửa");
    await page.screenshot({ path: join(EVIDENCE, "memory-earlier.png") });
    const again = page.locator("[data-memory-revision-restore='2']");
    await again.press("Enter");
    await expect(notice).toContainText("Đã dùng lại “Đặt tên nhánh bằng tiếng Anh, viết thường”.");
    await expect(changed.locator(".cc-memory-text").first()).toHaveText("Đặt tên nhánh bằng tiếng Anh, viết thường");
    await expect(again).toBeFocused();

    // Deleted, brought back, deleted again: then neither an earlier version nor another reading returns it.
    await changed.locator("[data-memory-delete]").press("Enter");
    await expect(changed).toHaveCount(0);
    await expect(page.locator("[data-memory-undo='notes']")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(changed).toHaveCount(1);
    await changed.locator("[data-memory-delete]").click();
    await expect(changed).toHaveCount(0);
    await expect(page.locator("[data-memory-removed]")).toContainText("Ở đây không giữ lại lời nào");
    // Without that note the version is either how things are now, or holds only what earlier specs left.
    if ((await read.locator("[data-memory-restore]").count()) > 0) {
      await read.locator("[data-memory-restore]").click();
      await expect(page.locator("[data-memory-notice='versions']")).toContainText("Đã quay lại như lúc");
    } else await expect(read).toContainText("Như hiện tại");
    await expect(changed).toHaveCount(0);
    await expect(kept).toHaveCount(0);

    await learning.locator("[data-segment='paused']").click();
    await expect(learning.locator("[data-memory-now]")).toContainText("Đang tạm dừng.");
    await expect(learning.locator("[data-memory-check]")).toHaveCount(0);
  } finally {
    await putBack(request);
  }
});

test("a reading in progress can be stopped, and changes nothing", async ({ page, request }) => {
  const said = "Mình thích chạy kiểm thử hẹp trước";
  try {
    await openApp(page);
    await say(page, `${said}.`);
    await expect(page.locator('.cc-row[data-role="user"]').filter({ hasText: said })).toBeVisible();
    await openTab(page, "memory");
    const learning = page.locator("[data-memory-learning]");
    await learning.locator("[data-segment='on']").click();
    await learning.locator("[data-memory-check='start']").press("Enter");
    // The same button, still focused, is now the way to stop.
    await expect(learning.locator("[data-memory-check='stop']")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(learning.locator("[data-memory-pass='stopped']")).toContainText("không có gì thay đổi");
    await expect(notes(page, said)).toHaveCount(0);
  } finally {
    await putBack(request);
  }
});

const DEMO = join(DATA_DIR, "workspace", "demo-app");

/** The fixture takes each second of sound for another sentence; one is all this journey says. */
async function hearOneSentence(page: Page): Promise<void> {
  let remaining = 32_000;
  await page.routeWebSocket(`ws://127.0.0.1:${NODE_PORT}/voice`, (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((frame) => {
      if (typeof frame === "string") return server.send(frame);
      if (remaining === 0) return;
      const audio = frame.subarray(0, remaining);
      remaining -= audio.byteLength;
      server.send(audio);
    });
  });
}

test("a project name heard wrong works at once, and is kept, narrowed, heard and forgotten from Memory", async ({ page, request }) => {
  test.setTimeout(120_000);
  mkdirSync(EVIDENCE, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", DEMO, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args]);
  // A voice that lives on this computer, as a desktop has and a headless browser does not.
  await page.addInitScript(() => {
    const spoken: string[] = [];
    Object.assign(window, { spokenNames: spoken });
    const voice = { name: "Local", lang: "vi-VN", localService: true, default: true, voiceURI: "local" };
    Object.defineProperty(window, "speechSynthesis", {
      value: Object.assign(new EventTarget(), { getVoices: () => [voice], cancel: () => undefined, speak: (words: { text: string }) => spoken.push(words.text) }),
    });
    Object.assign(window, { SpeechSynthesisUtterance: class { text: string; constructor(text: string) { this.text = text; } } });
  });
  mkdirSync(join(DEMO, ".git"));
  try {
    git("init", "--initial-branch=main");
    git("add", ".");
    git("commit", "-m", "initial");
    await hearOneSentence(page);
    await openApp(page);
    const reply = page.locator('.cc-row[data-role="assistant"]').last();
    const scripted = await request.post(`${GATEWAY}/voice-fixture/words`, { headers: authorized(), data: { words: "Tìm dự án Đê Mô Áp." } });
    expect(scripted.status()).toBe(200);
    await page.locator("[data-voice-open='true']").click();
    await expect(reply).toContainText("chưa xác minh", { timeout: 30_000 });
    await page.locator("[data-voice-end]").click();
    await say(page, "Ý tôi là demo-app");
    await expect(reply).toContainText("Trong cuộc trò chuyện này, “Đê Mô Áp” là demo-app.", { timeout: 20_000 });
    await expect(reply).toContainText("nhớ tên này");
    await say(page, "Tìm dự án Đê Mô Áp.");
    await expect(reply).toContainText("Đã tìm thấy dự án Git", { timeout: 20_000 });

    await openTab(page, "memory");
    const name = page.locator("[data-memory-name]");
    await expect(name).toHaveCount(1, { timeout: 20_000 });
    await expect(name).toHaveAttribute("data-memory-name-state", "offered");
    await expect(name).toContainText("“Đê Mô Áp” là demo-app");
    await expect(name).toContainText("nghe được trong");
    await expect(name).toContainText("Chưa lưu.");
    await name.scrollIntoViewIfNeeded();
    await page.screenshot({ path: join(EVIDENCE, "memory-name-offered.png") });
    await name.locator("[data-memory-hear]").click();
    expect(await page.evaluate(() => (window as unknown as { spokenNames: string[] }).spokenNames)).toEqual(["Đê Mô Áp"]);

    await name.locator("[data-memory-keep='node']").press("Enter");
    await expect(name).toHaveAttribute("data-memory-name-state", "kept");
    await expect(name).toContainText("Mọi cuộc trò chuyện");
    await expect(name.locator("[data-memory-edit]")).toBeFocused();
    await page.keyboard.press("Enter");
    await page.locator("[data-memory-form='name'] [data-memory-scope]").selectOption("conversation");
    await page.locator("[data-memory-form='name'] [data-memory-save]").click();
    await expect(name).toContainText("Chỉ cuộc trò chuyện đó");
    await expect(page.locator("[data-memory-notice='names']")).toContainText("“Đê Mô Áp” giờ dùng ở: Chỉ cuộc trò chuyện đó.");
    await page.locator("[data-memory-undo='names']").click();
    await expect(name).toContainText("Mọi cuộc trò chuyện");
    await name.locator("[data-memory-earlier] > summary").click();
    await expect(name.locator("[data-memory-revision='2']")).toContainText("Chỉ cuộc trò chuyện đó");
    await name.locator("[data-memory-revision-restore='2']").click();
    await expect(page.locator("[data-memory-notice='names']")).toContainText("Đã dùng lại “Đê Mô Áp”.");
    await expect(name.locator(".cc-memory-meta").first()).toContainText("Chỉ cuộc trò chuyện đó");

    await name.locator("[data-memory-forget]").press("Enter");
    await expect(name).toHaveCount(0);
    await expect(page.locator("[data-memory-undo='names']")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(name).toHaveCount(1);
    await name.locator("[data-memory-forget]").click();
    await expect(name).toHaveCount(0);
    await page.keyboard.press("Escape");
    await say(page, "Tìm dự án Đê Mô Áp.");
    await expect(reply).toContainText("chưa xác minh", { timeout: 20_000 });
  } finally {
    await putBack(request);
    await rm(join(DEMO, ".git"), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("a copy goes out to a file and comes back in without what was deleted, and any other file is refused", async ({ page, request }) => {
  const [first, second] = ["Báo cáo viết theo thứ tự thời gian", "Bản phác thảo để riêng một thư mục"] as const;
  try {
    await openApp(page);
    await openTab(page, "memory");
    for (const text of [first, second]) {
      await page.locator("[data-memory-write]").click();
      await page.keyboard.type(text);
      await page.locator("[data-memory-form='note'] [data-memory-save]").click();
      await expect(notes(page, text)).toHaveCount(1);
      await expect(page.locator("[data-memory-write]")).toBeFocused();
    }
    const asked = page.waitForEvent("download");
    await page.locator("[data-memory-export]").click();
    const download = await asked;
    expect(download.suggestedFilename()).toMatch(/^clark-memory-\d{4}-\d\d-\d\d\.json$/u);
    const file = await download.path();
    expect(readFileSync(file, "utf8")).toContain(second);

    await notes(page, second).locator("[data-memory-delete]").click();
    await expect(notes(page, second)).toHaveCount(0);
    const picker = page.locator("[data-memory-import-file]");
    const notice = page.locator("[data-memory-notice='copy']");
    await picker.setInputFiles(file);
    await expect(notice).toContainText("Đã thêm 0 điều");
    await expect(notice).toContainText("Bạn đã xoá điều này trước đây.");
    await expect(notes(page, first)).toHaveCount(1);
    await expect(notes(page, second)).toHaveCount(0);
    await picker.setInputFiles({ name: "grants.json", mimeType: "application/json", buffer: Buffer.from('{"grants":["exec"]}') });
    await expect(notice).toHaveText("Chưa thêm gì: đây không phải tệp do Clark lưu ra.");
  } finally {
    await putBack(request);
  }
});
