import { join } from "node:path";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { startOwnNode, type OwnNode } from "./own-node.ts";

/**
 * Pointing at things on the canvas in a real browser: by voice with presses, by where they stand, and by typing.
 *
 * The microphone is Chromium's own synthetic one and what it "says" is scripted on the node, so what is shown here is
 * the way from the page's audio, screen and presses to the canvas. How well real speech is recognised is not.
 */

interface Bench {
  node: OwnNode;
  page: Page;
  api: <T>(method: string, path: string, body?: unknown) => Promise<T>;
}

const test = base.extend<{ bench: Bench }>({
  bench: async ({ page }, use, info) => {
    const node = await startOwnNode(`pointing ${String(info.workerIndex)}`, { CC_DIRECTORY_INDEX: join(process.cwd(), "apps", "web", "e2e", "fixtures", "directory.json") });
    const api: Bench["api"] = async (method, path, body) => {
      const response = await fetch(`${node.origin}${path}`, {
        method,
        headers: { authorization: `Bearer ${node.localToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`${method} ${path} failed: ${String(response.status)} ${text}`);
      return JSON.parse(text) as never;
    };
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await use({ node, page, api });
    } finally {
      await page.close();
      await node.stop();
    }
  },
});

interface Scene {
  sceneId: string;
  cursor: string;
  items: { itemId: string; groupId: string | null }[];
}
const scene = async ({ api }: Bench): Promise<Scene> => (await api<{ scene: Scene }>("GET", "/workspace")).scene;
const items = async (bench: Bench): Promise<string[]> => (await scene(bench)).items.map((item) => item.itemId).toSorted();

let commands = 0;
/** What another screen of the same person does to the canvas. */
async function elsewhere(bench: Bench, ...changes: object[]): Promise<void> {
  const { sceneId, cursor } = await scene(bench);
  const { outcomes } = await bench.api<{ outcomes: { status: string }[] }>("POST", `/workspace/scenes/${sceneId}/commands`, {
    v: 1, clientId: "client_elsewhere", after: cursor,
    commands: changes.map((change) => ({ v: 1, commandId: `cmd_pointing${String((commands += 1))}`, base: cursor, ...change })),
  });
  expect(outcomes.map((outcome) => outcome.status)).toEqual(changes.map(() => "applied"));
}
const note = (id: string, title: string, x: number, y = 0): object => ({ type: "item.add", itemId: `sitem_${id}`, target: { kind: "note" }, title, note: title, position: { x, y }, size: { width: 240, height: 160 } });

const composer = (page: Page): Locator => page.locator("[data-composer='true']");
const card = (page: Page, id: string): Locator => page.locator(`[data-canvas-item="sitem_${id}"]`);
const marks = (page: Page): Locator => page.locator("[data-turn-target]");
async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function openCanvas(bench: Bench, ...notes: object[]): Promise<void> {
  const { page, node, api } = bench;
  const { conversationId } = await api<{ conversationId: string }>("POST", "/conversations", { title: "Kế hoạch mở quán" });
  await elsewhere(bench, ...notes);
  await page.addInitScript((id) => {
    localStorage.setItem("cc_onboarded", "1");
    sessionStorage.setItem("cc_conversation", id);
  }, conversationId);
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await send(page, "mở canvas");
  // Nobody points at something before it can be seen, and the canvas fades in from nothing.
  await expect(page.locator("[data-canvas-item]")).toHaveCount(notes.length);
  await expect(page.locator(".cc-canvas")).toHaveCSS("opacity", "1");
}

/** Opens the microphone on a sentence that takes this long to say. Comes back once the node has heard it begin. */
async function speak({ page, api }: Bench, words: string, seconds: number): Promise<void> {
  await api("POST", "/voice-fixture/words", { words, seconds });
  const opened = page.waitForEvent("websocket", { predicate: (socket) => socket.url().endsWith("/voice"), timeout: 20_000 });
  await page.locator('[data-voice-open="true"]').click();
  const socket = await opened;
  // Then it asks what was on the screen at that moment.
  await socket.waitForEvent("framereceived", { predicate: ({ payload }) => String(payload).includes('"turn-scene-ask"'), timeout: 20_000 });
}

test("two things pressed while speaking are the two that are meant, wherever the pointer comes to rest", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("budget", "Ngân sách", -400), note("menu", "Thực đơn", 0), note("photos", "Ảnh quán", 400));
  await speak(bench, "gom hai cái này", 4);
  await card(page, "budget").click({ position: { x: 60, y: 60 } });
  await card(page, "menu").click({ position: { x: 60, y: 60 } });
  await card(page, "photos").hover();
  const grouped = async (): Promise<string[]> => (await scene(bench)).items.filter((item) => item.groupId !== null).map((item) => item.itemId).toSorted();
  await expect.poll(grouped, { timeout: 20_000 }).toEqual(["sitem_budget", "sitem_menu"]);
  expect(await items(bench), "nothing else came of it").toHaveLength(3);
});

test("the one on the left is the one that stood there when the sentence began", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("budget", "Ngân sách", -400), note("menu", "Thực đơn", 0), note("photos", "Ảnh quán", 400));
  await speak(bench, "xóa cái bên trái", 8);
  // While it is still being said, another screen carries it to the far right and puts something new in its place.
  await elsewhere(bench, { type: "item.move", itemId: "sitem_budget", position: { x: 800, y: 0 } }, note("decoy", "Mục mới", -400));
  await expect(card(page, "decoy")).toBeVisible({ timeout: 6_000 });
  expect(await items(bench), "it is still being said").toHaveLength(4);
  await expect.poll(() => items(bench), { timeout: 20_000 }).toEqual(["sitem_decoy", "sitem_menu", "sitem_photos"]);
});

test("a typed sentence points at the same things, asks once when two fit, and a number answers it", async ({ bench }) => {
  const { page } = bench;
  await openCanvas(bench, note("first", "Bảng giá", -400, -120), note("second", "Bảng ca", -400, 120), note("photos", "Ảnh quán", 400));
  await send(page, "xóa cái bên trái");
  await expect(page.locator("[data-turn-marks='asking']")).toBeAttached();
  await expect(marks(page)).toHaveCount(2);
  expect(await items(bench), "nothing is done while it is not known which").toHaveLength(3);
  // Half a sentence that is being written stays where it is.
  await composer(page).fill("còn việc này nữa");
  await page.locator("[data-turn-target='item:sitem_second']").getByRole("button").click();
  await expect.poll(() => items(bench), { timeout: 20_000 }).toEqual(["sitem_first", "sitem_photos"]);
  await expect(composer(page)).toHaveValue("còn việc này nữa");
  await composer(page).fill("");

  await card(page, "photos").focus();
  await page.keyboard.press("Space");
  await send(page, "open cái này");
  await expect(page.locator("[data-canvas-item='sitem_photos'][data-presented]")).toBeVisible();
  await expect(page.locator("[data-turn-target='item:sitem_photos']")).toHaveAttribute("data-why", "selected");
});
