import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { test } from "./layout-journeys.ts";
import { closePageAfterEach } from "./close-page.ts";
import { saysItIsOpen } from "./screens-bench.ts";

closePageAfterEach();

/**
 * The suggestions the node offers, and what pressing one does.
 *
 * Seeded through the gateway's own API rather than by hoping the database already holds a session: the claim is
 * that a node which has seen work offers it back, and that claim has to be made about data this test put there.
 *
 * A conversation chip reopens an exact saved thread. Other suggestions still send their own sentences.
 */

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
  const parsed = JSON.parse(readFileSync(path, "utf8")) as { localToken?: unknown };
  if (typeof parsed.localToken !== "string" || parsed.localToken === "") {
    throw new Error(`no local token in ${path}`);
  }
  return parsed.localToken;
}

/** Put a session in the node's own records, so there is something to be reminded of. */
async function seedConversation(request: APIRequestContext, title = "Phiên để kiểm tra gợi ý"): Promise<string> {
  const response = await request.post(`${GATEWAY}/conversations`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { title },
  });
  expect(response.ok()).toBe(true);
  const body = (await response.json()) as { conversationId?: unknown };
  if (typeof body.conversationId !== "string" || body.conversationId === "") {
    throw new Error("the node created a conversation without naming it");
  }
  return body.conversationId;
}

async function openApp(page: Page): Promise<void> {
  await page.goto(`/?token=${token()}&gateway=${encodeURIComponent(GATEWAY)}`);
}

test("a chip drawn from the node's own records says where it came from", async ({ page, request }) => {
  await seedConversation(request);
  await openApp(page);

  const chip = page.locator("[data-suggestion-source]").first();
  await expect(chip).toBeVisible({ timeout: 20_000 });
  // The source is one of the records the node reads, and the chip says which one in words a person can read.
  await expect(chip).toHaveAttribute("data-suggestion-source", /^(conversation|task|pin|project|memory)$/);
  await expect(chip.locator(".cc-chip-detail")).not.toBeEmpty();
});

/** Send a message as a program would, or as the person's own composer does: only their words are remembered. */
async function seedMessage(request: APIRequestContext, text: string, demo = false, composer = false): Promise<string> {
  const id = await seedConversation(request);
  const response = await request.post(`${GATEWAY}/conversations/${id}/messages`, {
    headers: { authorization: `Bearer ${token()}`, ...(composer ? { "x-clarkcant-surface": "composer" } : {}) },
    data: { text, demo },
  });
  expect(response.ok()).toBe(true);
  return id;
}

test("pressing a memory suggestion sends the sentence it showed", async ({ page, request }) => {
  await seedMessage(request, "nhớ rằng: người dùng thích câu trả lời ngắn, không lan man", false, true);
  // A program with the token asks later. Were it kept, the newest note would be the one offered.
  await seedMessage(request, "nhớ rằng: một chương trình muốn được nhớ điều này");
  await openApp(page);

  const chip = page.locator('[data-suggestion-source="memory"]');
  await expect(chip).toBeVisible({ timeout: 20_000 });
  const sentence = await chip.getAttribute("data-suggestion");
  expect(sentence).toContain("câu trả lời ngắn");

  await chip.click();
  // It went through the same turn a typed message takes, so the timeline shows it as a message from the person.
  await expect(page.locator('.cc-row[data-role="user"]').last()).toContainText(sentence!.slice(0, 16), {
    timeout: 20_000,
  });
});

function workCounts() {
  const db = new DatabaseSync(join(DATA_DIR, "node.sqlite"), { readOnly: true });
  try {
    return db.prepare(`SELECT (SELECT count(*) FROM conversations) AS conversations,
      (SELECT count(*) FROM messages WHERE role = 'user') AS messages,
      (SELECT count(*) FROM tasks) AS tasks`).get();
  } finally {
    db.close();
  }
}

async function setLanguage(request: APIRequestContext, value: "en" | "vi"): Promise<void> {
  const response = await request.put(`${GATEWAY}/preferences/experience.language`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { value },
  });
  expect(response.ok()).toBe(true);
}

/** Pause one real request before it reaches the node, so the other action can finish first. */
async function holdRequest(page: Page, path: string) {
  const url = GATEWAY + path;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(url, async (route) => {
    await gate;
    await route.continue();
  });
  return { started: page.waitForRequest(url), release };
}

test.describe("reopening the suggested conversation without a model", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test.afterEach(async ({ request }) => setLanguage(request, "vi"));

  for (const locale of ["vi", "en"] as const) {
    for (const input of ["keyboard", "touch"] as const) {
      test(`${locale} by ${input} opens the saved thread without starting work`, async ({ page, request }) => {
        await setLanguage(request, locale);
        const saved = "cho tui xem biểu đồ";
        const id = await seedMessage(request, saved, true);
        await page.addInitScript((language) => {
          localStorage.setItem("cc.locale", language);
          const media = navigator.mediaDevices;
          const capture = media.getUserMedia.bind(media);
          media.getUserMedia = (constraints) => {
            document.documentElement.dataset.captureRequested = "true";
            return capture(constraints);
          };
        }, locale);
        await openApp(page);
        await expect(page.locator("[data-needs-model]")).toBeVisible();
        const chip = page.getByRole("button", { name: locale === "vi" ? /Mở lại cuộc trò chuyện gần nhất/ : /Reopen the last conversation/ });
        await expect(chip).toBeVisible();
        const before = workCounts();
        const writes: string[] = [];
        page.on("request", (outgoing) => {
          const { pathname } = new URL(outgoing.url());
          if (!["GET", "OPTIONS"].includes(outgoing.method()) && !saysItIsOpen(pathname)) writes.push(pathname);
        });

        if (input === "keyboard") await chip.press("Enter");
        else await chip.tap();
        await expect(page.locator('.cc-row[data-role="user"]')).toHaveText([saved]);
        expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBe(id);
        expect(workCounts()).toEqual(before);
        expect(writes).toEqual([]);
        await expect(page.locator("html")).not.toHaveAttribute("data-capture-requested");
        await page.reload();
        await expect(page.locator('.cc-row[data-role="user"]')).toHaveText([saved]);
      });
    }
  }

  test("a newer session invalidates the offer instead of redirecting the press", async ({ page, request }) => {
    await seedConversation(request);
    await openApp(page);
    const chip = page.locator('[data-suggestion-source="conversation"]');
    await expect(chip).toBeVisible();
    await seedConversation(request, "Phiên khác");
    const before = workCounts();
    await chip.press("Enter");
    await expect(page.getByRole("status").filter({ hasText: "Không mở được cuộc trò chuyện này" })).toBeVisible();
    await expect(chip).toBeFocused();
    expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBeNull();
    expect(workCounts()).toEqual(before);
  });

  test("a session removed before its timeline loads is reported and forgotten", async ({ page, request }) => {
    const id = await seedConversation(request);
    await openApp(page);
    const chip = page.locator('[data-suggestion-source="conversation"]');
    await expect(chip).toBeVisible();
    const timeline = await holdRequest(page, `/conversations/${id}/timeline?*`);
    try {
      await chip.press("Enter");
      await timeline.started;
      const removed = await request.post(`${GATEWAY}/conversations/${id}/delete`, {
        headers: { authorization: `Bearer ${token()}` },
        data: {},
      });
      expect(await removed.json()).toMatchObject({ deleted: true });
    } finally {
      timeline.release();
    }
    await expect(page.getByText(/Không mở được cuộc trò chuyện này/)).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBeNull();
  });

  test("a timeline for another session never replaces the offered conversation", async ({ page, request }) => {
    const other = await seedMessage(request, "cho tui xem biểu đồ", true);
    const offered = await seedConversation(request);
    await openApp(page);
    await page.route(`${GATEWAY}/conversations/${offered}/timeline?*`, (route) =>
      route.continue({ url: route.request().url().replace(offered, other) }),
    );
    await page.locator('[data-suggestion-source="conversation"]').tap();
    await expect(page.getByText(/Không mở được cuộc trò chuyện này/)).toBeVisible();
    await expect(page.locator('.cc-row[data-role="user"]')).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBeNull();
  });

  test("voice starting on an empty screen cancels an outstanding shortcut", async ({ page, request }) => {
    const previous = await seedMessage(request, "cho tui xem biểu đồ", true);
    await openApp(page);
    const chip = page.locator('[data-suggestion-source="conversation"]');
    await expect(chip).toBeVisible();
    const check = await holdRequest(page, "/suggestions?language=*");
    const creation = await holdRequest(page, "/conversations");
    const created = page.waitForResponse(`${GATEWAY}/conversations`);
    try {
      await chip.press("Enter");
      await check.started;
      await page.locator('button[data-voice-open="true"]').click();
      await creation.started;
      check.release();
      await (await check.started).response();
      await expect(chip).toHaveAttribute("aria-busy", "false");
      await expect(chip).toBeDisabled();
      expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBeNull();
    } finally {
      check.release();
      creation.release();
      await created;
    }
    const { conversationId } = await (await created).json() as { conversationId: string };
    expect(conversationId).not.toBe(previous);
    await expect(page.locator("[data-voice-state]")).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBe(conversationId);
    await page.locator("[data-voice-end]").click();
  });

  test("starting over discards a late voice creation without changing the remembered session", async ({ page, request }) => {
    await seedConversation(request);
    await openApp(page);
    const chip = page.locator('[data-suggestion-source="conversation"]');
    await expect(chip).toBeEnabled();
    const creation = await holdRequest(page, "/conversations");
    try {
      await page.locator('button[data-voice-open="true"]').click();
      await creation.started;
      await expect(chip).toBeDisabled();
      await page.locator("[data-home]").click();
    } finally {
      creation.release();
    }
    await (await creation.started).response();
    await expect(chip).toBeEnabled();
    await expect(page.locator("[data-voice-state]")).toHaveCount(0);
    expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBeNull();
  });

  test("a draft started while checking the offer cancels the switch", async ({ page, request }) => {
    await seedConversation(request);
    await openApp(page);
    const chip = page.locator('[data-suggestion-source="conversation"]');
    await expect(chip).toBeVisible();
    const composer = page.locator("[data-composer]");
    const check = await holdRequest(page, "/suggestions?language=*");
    try {
      await chip.press("Enter");
      await check.started;
      await expect(chip).toHaveAttribute("aria-busy", "true");
      await composer.fill("Giữ bản nháp");
      await expect(chip).toBeDisabled();
      await expect(page.getByRole("status").filter({ hasText: "bản nháp" })).toBeVisible();
    } finally {
      check.release();
    }
    await (await check.started).response();
    await expect(chip).toHaveAttribute("aria-busy", "false");
    await expect(composer).toHaveValue("Giữ bản nháp");
    expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBeNull();
  });

  test("an attachment blocks the switch during upload and once stored", async ({ page, request }) => {
    await seedConversation(request);
    await openApp(page);
    const chip = page.locator('[data-suggestion-source="conversation"]');
    await expect(chip).toBeEnabled();
    const upload = await holdRequest(page, "/attachments");
    const file = page.locator('[data-attachment-chip="draft.txt"]');
    try {
      await page.locator("[data-attachment-input]").setInputFiles({
        name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("draft"),
      });
      await upload.started;
      await expect(file).toHaveAttribute("data-attachment-state", "checking");
      await expect(chip).toBeDisabled();
      await expect(page.getByRole("status").filter({ hasText: "bản nháp" })).toBeVisible();
    } finally {
      upload.release();
    }
    await expect(file).toHaveAttribute("data-attachment-state", "ready");
    await expect(chip).toBeDisabled();
  });
});

/**
 * The issue's own criterion for this feature: seed two different sessions, and the next open offers the one that was
 * touched last.
 *
 * The two are made distinguishable on purpose. Two conversations created in the same millisecond tie on
 * `updated_at`, and a test that passes on a tie says nothing about recency, so the older one is created first and the
 * clock is given a moment before the newer one exists.
 */
test("with two sessions behind it, the offer is the one touched last", async ({ page, request }) => {
  const older = await seedConversation(request, "Phiên cũ hơn");
  await new Promise((resolve) => setTimeout(resolve, 25));
  const newer = await seedConversation(request, "Phiên mới nhất");

  const listed = await request.get(`${GATEWAY}/suggestions`, {
    headers: { authorization: `Bearer ${token()}` },
  });
  expect(listed.ok()).toBe(true);
  const body = (await listed.json()) as { items?: { source?: string; ref?: string }[] };
  const session = body.items?.find((item) => item.source === "conversation");

  // The offer points at the session touched last, not at the first one that happens to exist.
  expect(session?.ref).toBe(newer);
  expect(session?.ref).not.toBe(older);

  // And the app draws it: a chip whose source is the session, on the first screen, from the node rather than a
  // static list.
  await openApp(page);
  await expect(page.locator('[data-suggestion-source="conversation"]')).toBeVisible({ timeout: 20_000 });
});
