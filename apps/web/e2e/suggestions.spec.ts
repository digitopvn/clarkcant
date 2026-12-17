import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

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

async function seedMessage(request: APIRequestContext, text: string, demo = false): Promise<string> {
  const id = await seedConversation(request);
  const response = await request.post(`${GATEWAY}/conversations/${id}/messages`, {
    headers: { authorization: `Bearer ${token()}` },
    data: { text, demo },
  });
  expect(response.ok()).toBe(true);
  return id;
}

test("pressing a memory suggestion sends the sentence it showed", async ({ page, request }) => {
  await seedMessage(request, "nhớ rằng: người dùng thích câu trả lời ngắn, không lan man");
  await openApp(page);

  const chip = page.locator('[data-suggestion-source="memory"]');
  await expect(chip).toBeVisible({ timeout: 20_000 });
  const sentence = await chip.getAttribute("data-suggestion");
  expect(sentence).toBeTruthy();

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
        const chip = page.getByRole("button", { name: locale === "vi" ? /Mở lại phiên gần nhất/ : /Reopen the last session/ });
        await expect(chip).toBeVisible();
        const before = workCounts();
        const writes: string[] = [];
        page.on("request", (outgoing) => {
          if (!["GET", "OPTIONS"].includes(outgoing.method())) writes.push(new URL(outgoing.url()).pathname);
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
    await expect(page.getByRole("status").filter({ hasText: "Không xác định được phiên này" })).toBeVisible();
    await expect(chip).toBeFocused();
    expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBeNull();
    expect(workCounts()).toEqual(before);
  });

  test("a draft started while checking the offer cancels the switch", async ({ page, request }) => {
    await seedConversation(request);
    await openApp(page);
    const chip = page.locator('[data-suggestion-source="conversation"]');
    await expect(chip).toBeVisible();
    const composer = page.locator("[data-composer]");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route(`${GATEWAY}/suggestions`, async (route) => {
      await gate;
      await route.continue();
    });
    const answered = page.waitForResponse(`${GATEWAY}/suggestions`);
    try {
      await chip.press("Enter");
      await expect(chip).toHaveAttribute("aria-busy", "true");
      await composer.fill("Giữ bản nháp");
      await expect(chip).toBeDisabled();
      await expect(page.getByRole("status").filter({ hasText: "bản nháp" })).toBeVisible();
    } finally {
      release();
    }
    await answered;
    await expect(chip).toHaveAttribute("aria-busy", "false");
    await expect(composer).toHaveValue("Giữ bản nháp");
    expect(await page.evaluate(() => sessionStorage.getItem("cc_conversation"))).toBeNull();
  });

  test("an attachment blocks the switch during upload and once stored", async ({ page, request }) => {
    await seedConversation(request);
    await openApp(page);
    const chip = page.locator('[data-suggestion-source="conversation"]');
    await expect(chip).toBeEnabled();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route(`${GATEWAY}/attachments`, async (route) => {
      await gate;
      await route.continue();
    });
    const file = page.locator('[data-attachment-chip="draft.txt"]');
    try {
      await page.locator("[data-attachment-input]").setInputFiles({
        name: "draft.txt", mimeType: "text/plain", buffer: Buffer.from("draft"),
      });
      await expect(file).toHaveAttribute("data-attachment-state", "checking");
      await expect(chip).toBeDisabled();
      await expect(page.getByRole("status").filter({ hasText: "bản nháp" })).toBeVisible();
    } finally {
      release();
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
