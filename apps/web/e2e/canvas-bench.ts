import { join } from "node:path";

import { expect, type Frame, type Locator, type Page } from "@playwright/test";

import { test as base } from "./layout-journeys.ts";
import { startOwnNode, type OwnNode } from "./own-node.ts";

/** A canvas of notes on a node of its own, for journeys about what a sentence means by the things on it. */

export interface Bench {
  node: OwnNode;
  page: Page;
  api: <T>(method: string, path: string, body?: unknown) => Promise<T>;
}

export const test = base.extend<{ bench: Bench }>({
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

export interface Scene {
  sceneId: string;
  cursor: string;
  items: { itemId: string; title: string; groupId: string | null; position: { x: number; y: number } }[];
}
export const scene = async ({ api }: Bench): Promise<Scene> => (await api<{ scene: Scene }>("GET", "/workspace")).scene;
export const items = async (bench: Bench): Promise<string[]> => (await scene(bench)).items.map((item) => item.itemId).toSorted();

let commands = 0;
/** What another screen of the same person does to the canvas. */
export async function elsewhere(bench: Bench, ...changes: object[]): Promise<void> {
  const { sceneId, cursor } = await scene(bench);
  const { outcomes } = await bench.api<{ outcomes: { status: string }[] }>("POST", `/workspace/scenes/${sceneId}/commands`, {
    v: 1, clientId: "client_elsewhere", after: cursor,
    commands: changes.map((change) => ({ v: 1, commandId: `cmd_pointing${String((commands += 1))}`, base: cursor, ...change })),
  });
  expect(outcomes.map((outcome) => outcome.status)).toEqual(changes.map(() => "applied"));
}
export const note = (id: string, title: string, x: number, y = 0): object => ({ type: "item.add", itemId: `sitem_${id}`, target: { kind: "note" }, title, note: title, position: { x, y }, size: { width: 240, height: 160 } });

export const composer = (page: Page): Locator => page.locator("[data-composer='true']");
export const card = (page: Page, id: string): Locator => page.locator(`[data-canvas-item="sitem_${id}"]`);
export async function send(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

export async function openCanvas(bench: Bench, ...notes: object[]): Promise<void> {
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
export async function speak({ page, api }: Bench, words: string, seconds: number): Promise<void> {
  await api("POST", "/voice-fixture/words", { words, seconds });
  const opened = page.waitForEvent("websocket", { predicate: (socket) => socket.url().endsWith("/voice"), timeout: 20_000 });
  await page.locator('[data-voice-open="true"]').click();
  const socket = await opened;
  // Then it asks what was on the screen at that moment.
  await socket.waitForEvent("framereceived", { predicate: ({ payload }) => String(payload).includes('"turn-scene-ask"'), timeout: 20_000 });
}

/** The frame package installed, its widget composed and put on the canvas without being pinned. */
export async function frameOnCanvas({ page, node, api }: Bench): Promise<string> {
  await api("POST", "/packages/install", { packageId: "com.example.frame-widget", version: "1.0.0", localDigest: "sha256:frame-widget-digest" });
  await page.addInitScript(() => localStorage.setItem("cc_onboarded", "1"));
  await page.goto(`${node.origin}/?token=${node.localToken}&gateway=${encodeURIComponent(node.origin)}`);
  await expect(page.locator('.cc-status[data-connection="ready"]')).toBeVisible({ timeout: 20_000 });
  await composer(page).waitFor();
  await send(page, "widget cách ly");
  const put = page.locator("[data-put-on-canvas^='widget:']").last();
  await expect(put).toBeVisible({ timeout: 20_000 });
  const instanceId = (await put.getAttribute("data-put-on-canvas"))!.slice("widget:".length);
  await put.click();
  await expect(page.locator("[data-canvas-item] [data-widget-frame]")).toHaveAttribute("data-frame-status", "ready", { timeout: 20_000 });
  return instanceId;
}

export async function isPinned({ api }: Bench, instanceId: string): Promise<boolean> {
  const { conversations } = await api<{ conversations: { conversationId: string }[] }>("GET", "/conversations");
  for (const conversation of conversations) {
    const timeline = await api<{ pins: { instanceId: string }[] }>("GET", `/conversations/${conversation.conversationId}/timeline`);
    if (timeline.pins.some((pin) => pin.instanceId === instanceId)) return true;
  }
  return false;
}

export type Box = { x: number; y: number; width: number; height: number };

/** Faster than anyone reads what appeared and answers it. */
export const BETWEEN_PRESSES_MS = 180;

export async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("not on screen");
  return found;
}

export const within = (point: { x: number; y: number }, area: Box): boolean =>
  point.x >= area.x && point.x <= area.x + area.width && point.y >= area.y && point.y <= area.y + area.height;
export const middle = (area: Box): { x: number; y: number } => ({ x: area.x + area.width / 2, y: area.y + area.height / 2 });

/** The part of an element a person can see and press: what is left after the window and everything that clips it. */
export const visible = (locator: Locator): Promise<Box> =>
  locator.evaluate((element) => {
    let { left, top, right, bottom } = element.getBoundingClientRect();
    [left, top, right, bottom] = [Math.max(left, 0), Math.max(top, 0), Math.min(right, window.innerWidth), Math.min(bottom, window.innerHeight)];
    for (let around = element.parentElement; around !== null; around = around.parentElement) {
      if (getComputedStyle(around).overflow === "visible") continue;
      const clip = around.getBoundingClientRect();
      [left, top, right, bottom] = [Math.max(left, clip.left), Math.max(top, clip.top), Math.min(right, clip.right), Math.min(bottom, clip.bottom)];
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  });

/** The document inside a widget's frame: what a test does there is what the widget's own code could do. */
export async function widgetDocument(page: Page, selector: string): Promise<Frame> {
  const frame = await (await page.locator(selector).elementHandle())?.contentFrame();
  if (frame === null || frame === undefined) throw new Error("no frame");
  return frame;
}

/**
 * Where a button is once it has stopped moving. A card grows into place on arrival, after a moment in which it stands
 * still a little lower: presses aimed at that first place would miss the button, and prove nothing.
 *
 * The waiting is done inside the page. A look from here costs a round trip, and on a slow machine a few of them add up
 * past the host's reading time: the first press of a run would then be a considered one, which is meant to count.
 */
export async function settled(button: Locator): Promise<Box> {
  return button.evaluate(async (element) => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => {
          const effect = animation.effect;
          return effect instanceof KeyframeEffect && effect.target?.contains(element) === true && effect.getTiming().iterations !== Infinity;
        })
        .map((animation) => animation.finished),
    );
    let last = element.getBoundingClientRect();
    for (let look = 0; look < 40; look += 1) {
      await new Promise((done) => setTimeout(done, 120));
      const now = element.getBoundingClientRect();
      if (now.width > 0 && Math.abs(now.x - last.x) < 1 && Math.abs(now.y - last.y) < 1) {
        return { x: now.x, y: now.y, width: now.width, height: now.height };
      }
      last = now;
    }
    throw new Error("the button never came to rest on screen");
  });
}

/** A person pressing one spot over and over. */
export async function pressRepeatedly(page: Page, point: { x: number; y: number }, times: number): Promise<void> {
  for (let press = 0; press < times; press += 1) {
    await page.mouse.click(point.x, point.y);
    await page.waitForTimeout(BETWEEN_PRESSES_MS);
  }
}
