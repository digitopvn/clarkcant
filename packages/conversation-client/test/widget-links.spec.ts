import { afterEach, describe, expect, it, vi } from "vitest";

import { MESSAGES_EN, MESSAGES_VI, type MessageKey } from "../src/i18n/messages.ts";
import { QUESTION_READING_MS as LINK_READING_MS, watchReadingPause } from "../src/host-question.tsx";
import { linkTitle, noLinkOpener, shellLinkOpener, webAddress } from "../src/widget-links.tsx";

/** What a host does with the address a widget asks it to open. */

const vi_t = (key: MessageKey): string => MESSAGES_VI[key];
const en_t = (key: MessageKey): string => MESSAGES_EN[key];

describe("the address a widget may ask a host to open", () => {
  it("takes a web address and names where it leads", () => {
    expect(webAddress("https://docs.example.test/guide?x=1")).toEqual({ url: "https://docs.example.test/guide?x=1", host: "docs.example.test" });
    expect(webAddress("http://127.0.0.1:4000/a")).toEqual({ url: "http://127.0.0.1:4000/a", host: "127.0.0.1:4000" });
  });

  it("shows a look-alike domain in the form that gives it away", () => {
    // A Cyrillic letter where a Latin one is expected.
    expect(webAddress("https://exаmple.com/")?.host).toMatch(/^xn--/);
  });

  it("refuses everything else, and a name before an @ that reads like the site", () => {
    for (const raw of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "mailto:a@b.test", "/relative", "", "https://bank.example@evil.test/"]) {
      expect(webAddress(raw)).toBeUndefined();
    }
  });
});

describe("opening it, from the window that asks", () => {
  it("opens a new tab with no opener in a browser", () => {
    const open = vi.fn();
    shellLinkOpener("http://example.test/", { open })?.();
    expect(open).toHaveBeenCalledWith("http://example.test/", "_blank", "noopener,noreferrer");
  });

  it("hands https to the desktop shell, and offers nothing for what the shell refuses", () => {
    const openExternal = vi.fn(async () => ({ ok: true }));
    const open = vi.fn();
    const desktop = { clarkcant: { openExternal }, open };

    shellLinkOpener("https://example.test/", desktop)?.();
    expect(openExternal).toHaveBeenCalledWith("https://example.test/");
    expect(shellLinkOpener("http://example.test/", desktop)).toBeUndefined();
    expect(open).not.toHaveBeenCalled();
  });

  it("offers nothing in a detached window, which has no way out of the app", () => {
    expect(noLinkOpener()).toBeUndefined();
  });

  it("says which widget is asking and where to, in both languages", () => {
    expect(linkTitle(en_t, "Weather", "example.test")).toBe("“Weather” wants to open a page on example.test");
    expect(linkTitle(vi_t, undefined, "example.test")).toBe("Widget này muốn mở một trang ở example.test");
    // A title cannot turn the sentence around.
    expect(linkTitle(en_t, "a‮b", "example.test")).toBe("“ab” wants to open a page on example.test");
  });
});

describe("how soon the question takes an answer", () => {
  afterEach(() => vi.useRealTimers());

  it("waits while the question is read, so the second press of a double press opens nothing", () => {
    vi.useFakeTimers();
    let ready = false;
    const stop = watchReadingPause((value) => (ready = value), () => true);
    expect(ready).toBe(false);
    vi.advanceTimersByTime(LINK_READING_MS - 100);
    expect(ready).toBe(false);
    vi.advanceTimersByTime(100);
    expect(ready).toBe(true);
    stop();
  });

  it("starts the wait over when the person was elsewhere", () => {
    vi.useFakeTimers();
    let ready = false;
    let attended = false;
    const stop = watchReadingPause((value) => (ready = value), () => attended);
    vi.advanceTimersByTime(LINK_READING_MS * 3);
    expect(ready).toBe(false);
    attended = true;
    vi.advanceTimersByTime(LINK_READING_MS + 100);
    expect(ready).toBe(true);
    attended = false;
    vi.advanceTimersByTime(100);
    expect(ready).toBe(false);
    attended = true;
    vi.advanceTimersByTime(200);
    expect(ready).toBe(false);
    stop();
    vi.advanceTimersByTime(LINK_READING_MS * 2);
    expect(ready).toBe(false);
  });
});
