import { expect, type Page } from "@playwright/test";

import { GATEWAY, token } from "./desktop-harness.ts";

/** The Orb in a browser journey: its microphone, which lets one sentence through at a time, and the parts of its tray. */

/** One second of 16 kHz PCM16, which the scripted recogniser hears as one sentence. */
const ONE_SENTENCE = 32_000;

export interface Voice {
  /** What the next session opened hears when its first sentence comes. The scripted recogniser takes its words as it opens. */
  script: (words: string) => Promise<void>;
  /** Let one sentence through, or the first or last half of one. */
  speak: (part?: "half") => void;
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
  const speak = (part?: "half"): void => {
    left = part === "half" ? ONE_SENTENCE / 2 : ONE_SENTENCE;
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

export const orb = (page: Page) => page.locator(".cc-voice-scrim");

/** Close the microphone as a person does. A page closed under a test still counts as the screen that listens, and the next one is asked first. */
export async function endVoice(page: Page): Promise<void> {
  const end = page.locator("[data-voice-end]");
  if ((await end.count()) === 0) return;
  await end.click();
  await expect(end).toHaveCount(0);
}
export const tray = (page: Page) => page.locator("[data-orb-tray]");
export const rows = (page: Page, state?: "attached" | "suggested") => page.locator(state === undefined ? "[data-tray-row]" : `[data-tray-row="${state}"]`);
export const names = (page: Page) => rows(page).locator(".cc-desk-name > bdi");
export const said = (page: Page) => page.locator("[data-desk-status]");

/** Count what the page plays and what it captures, from inside the page. */
export async function watchSound(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const scope = window as unknown as { __sounding: Set<unknown>; __asked: number; __tracks: MediaStreamTrack[]; __frames: number };
    scope.__sounding = new Set();
    scope.__asked = 0;
    scope.__tracks = [];
    scope.__frames = 0;
    const { start, stop } = AudioBufferSourceNode.prototype;
    AudioBufferSourceNode.prototype.start = function (...args) {
      scope.__sounding.add(this);
      this.addEventListener("ended", () => scope.__sounding.delete(this));
      return start.apply(this, args);
    };
    AudioBufferSourceNode.prototype.stop = function (...args) {
      scope.__sounding.delete(this);
      return stop.apply(this, args);
    };
    const devices = navigator.mediaDevices;
    const ask = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (constraints) => {
      scope.__asked += 1;
      const stream = await ask(constraints);
      scope.__tracks.push(...stream.getTracks());
      return stream;
    };
  });
}

export const sounding = (page: Page) => page.evaluate(() => (window as unknown as { __sounding: Set<unknown> }).__sounding.size);
export const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: number }).__asked);
/** Whether any microphone this page opened is still sending sound into it. */
export const hearing = (page: Page) =>
  page.evaluate(() => (window as unknown as { __tracks: MediaStreamTrack[] }).__tracks.some((track) => track.readyState === "live" && track.enabled));

/** Say through the page's own signal that its window is hidden, or shown again. */
export const hide = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => value });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (value ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
