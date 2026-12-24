import { expect, type Page } from "@playwright/test";

import { GATEWAY, token } from "./desktop-harness.ts";

/** The Orb in a browser journey: its microphone, which lets one sentence through at a time, and the parts of its tray. */

/** One second of 16 kHz PCM16, which the scripted recogniser hears as one sentence. */
const ONE_SENTENCE = 32_000;

export interface Voice {
  /** What the next session opened hears when its first sentence comes. The scripted recogniser takes its words as it opens. */
  script: (words: string) => Promise<void>;
  /** Let one sentence through. */
  speak: () => void;
  /** Close the Orb, open it again and say this: a sentence on its own, with whatever the tray holds now. */
  sayOnTheOrb: (words: string) => Promise<void>;
  /** Every control frame the page sent. */
  frames: Record<string, unknown>[];
  fromNode: (frame: string) => void;
  /** Two seconds of the answer being read, as the provider sends it. */
  readAloud: () => void;
}

/** The microphone's sound stops at a gate that opens for one sentence. Set before the page is opened, whose sockets it stands in. */
export async function gateVoice(page: Page, node = () => ({ origin: GATEWAY, token: token() })): Promise<Voice> {
  let left = 0;
  const frames: Record<string, unknown>[] = [];
  let toPage: ((frame: string | Buffer) => void) | undefined;
  await page.routeWebSocket((url) => url.pathname === "/voice", (socket) => {
    const server = socket.connectToServer();
    toPage = (frame) => socket.send(frame);
    socket.onMessage((frame) => {
      if (typeof frame === "string") {
        frames.push(JSON.parse(frame) as Record<string, unknown>);
        return server.send(frame);
      }
      if (left === 0) return;
      const heard = frame.subarray(0, left);
      left -= heard.byteLength;
      server.send(heard);
    });
  });
  const script = async (words: string): Promise<void> => {
    const { origin, token: key } = node();
    const answer = await page.request.post(`${origin}/voice-fixture/words`, { headers: { authorization: `Bearer ${key}` }, data: { words } });
    expect(answer.status()).toBe(200);
  };
  const speak = (): void => {
    left = ONE_SENTENCE;
  };
  return {
    frames,
    fromNode: (frame) => toPage?.(frame),
    readAloud: () => toPage?.(Buffer.alloc(96_000, 12)),
    script,
    speak,
    sayOnTheOrb: async (words) => {
      await page.locator("[data-voice-end]").click();
      await script(words);
      await openOrb(page);
      speak();
    },
  };
}

export async function openOrb(page: Page): Promise<void> {
  await page.locator('button[data-voice-open="true"]').click();
  await expect(page.locator('[data-voice-state="listening"]')).toBeVisible({ timeout: 15_000 });
}

/**
 * Leave the page the way a person does, so that the node hears that its talk is over. The test runner closes a page
 * without that, and the node then holds the talk for twelve seconds, in which the next Orb is told that Clark is talking
 * elsewhere. A page from another address than its node cannot say it as it goes, so an open Orb is closed first.
 */
export async function leavePage(page: Page): Promise<void> {
  const end = page.locator("[data-voice-end]");
  if (await end.isVisible()) {
    const told = page.waitForResponse((answer) => answer.url().includes("/workspace/screens/") && answer.request().postData()?.includes('"voice":false') === true);
    await Promise.all([told, end.click()]);
  }
  await page.goto("about:blank");
}

export const orb = (page: Page) => page.locator(".cc-voice-scrim");
export const tray = (page: Page) => page.locator("[data-orb-tray]");
export const rows = (page: Page, state?: "attached" | "suggested") => page.locator(state === undefined ? "[data-tray-row]" : `[data-tray-row="${state}"]`);
export const names = (page: Page) => rows(page).locator(".cc-desk-name > bdi");
export const said = (page: Page) => page.locator("[data-desk-status]");
