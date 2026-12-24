import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { GatewayClient } from "../src/api.ts";
import { LocaleProvider } from "../src/i18n/locale-context.tsx";
import { CATALOGS } from "../src/i18n/messages.ts";
import { VoiceOverlay, VoiceReviewOutcome, WAVEFORM_BARS, foldTranscriptUpdate, isLive, waveformBars } from "../src/VoiceOverlay.tsx";
import { rmsLevel, type VoiceTranscriptUpdate } from "../src/voice-session.ts";

it.each(["en", "vi"] as const)("shows the selected project and describes one read-only lookup in %s", (locale) => {
  const selection = {
    version: 1, conversationId: "conv_code", projectId: "proj_first", label: "Atlas", revision: crypto.randomUUID(),
  } as const;
  const markup = renderToStaticMarkup(createElement(LocaleProvider, {
    value: { locale, setLocale: () => undefined, t: (key) => CATALOGS[locale][key] },
    children: createElement(VoiceOverlay, {
      client: new GatewayClient({ baseUrl: "http://127.0.0.1:9", token: "" }),
      conversationId: selection.conversationId,
      selectedProject: { selection, current: () => true },
      onClose: () => undefined,
    }),
  }));
  const id = /aria-describedby="([^"]+)"/u.exec(markup)?.[1];
  expect(markup).toContain(`<bdi id="${id}" data-voice-project="true" title="@Atlas">@Atlas</bdi>`);
  expect(markup).toContain(CATALOGS[locale]["voice.projectHint"]);
  expect(markup).not.toContain(selection.projectId);
  expect(markup).not.toContain(selection.revision);
  expect(markup).not.toContain("data-voice-attachments");
});

it("has a voice conversation while its session is there, not because its view is open", () => {
  for (const state of ["connecting", "listening", "thinking", "speaking", "reconnecting"] as const) expect(isLive(state), state).toBe(true);
  for (const state of ["idle", "ended", "failed"] as const) expect(isLive(state), state).toBe(false);
});

it("does not offer to change reply sound before the audio session can apply it", () => {
  const markup = renderToStaticMarkup(createElement(VoiceOverlay, {
    client: new GatewayClient({ baseUrl: "http://127.0.0.1:9", token: "" }),
    conversationId: "conv_sound",
    onClose: () => undefined,
  }));
  const toggle = /<button\b[^>]*data-voice-reply-sound="true"[^>]*>/u.exec(markup)?.[0];
  expect(toggle).toContain("disabled");
});

it("keeps the visible screenshot in view when only an edit can be undone", () => {
  const markup = renderToStaticMarkup(createElement(VoiceOverlay, {
    client: new GatewayClient({ baseUrl: "http://127.0.0.1:9", token: "" }),
    conversationId: "conv_site",
    websiteEdit: { revision: "rev_1", count: 1, current: () => true, apply: () => "applied" as const },
    onClose: () => undefined,
  }));
  expect(markup).toContain('data-voice-collapsed="true"');
  expect(markup).toContain('<p class="cc-voice-review-outcome" role="status" aria-atomic="true"></p>');
  expect(markup).not.toContain("rev_1");
});

describe("the compact screenshot review", () => {
  it("leaves an ordinary minimized session unchanged, with every button of its row named the same way", () => {
    const markup = renderToStaticMarkup(createElement(VoiceOverlay, {
      client: new GatewayClient({ baseUrl: "http://127.0.0.1:9", token: "" }),
      conversationId: "conv_site", startCollapsed: true, onClose: () => undefined,
    }));
    expect(markup).not.toContain("cc-voice-review-outcome");
    const buttons = markup.match(/<button\b[^>]*class="cc-voice-action[^>]*>.*?<\/button>/gu) ?? [];
    expect(buttons).toHaveLength(5);
    for (const button of buttons) {
      const [, name = "none"] = /aria-label="([^"]+)"/u.exec(button) ?? [];
      expect(button).toContain(`title="${name}"`);
      expect(button).toContain(`<span class="cc-voice-action-text">${name}</span>`);
    }
    expect(buttons.at(-1)).toContain(CATALOGS.vi["voice.typeInstead"]);
  });

  const outcome = (latest: VoiceTranscriptUpdate, problem?: string) =>
    renderToStaticMarkup(createElement(VoiceReviewOutcome, { latest, problem }));

  it.each(["Swapped the screenshots.", "Mình chưa xác nhận được thay đổi.", "I didn’t change the screenshots."])(
    "announces the final reply as received (%s)", (text) => {
      const markup = outcome({ role: "assistant", final: true, text });
      expect(markup).toContain('role="status" aria-atomic="true"');
      expect(markup).toContain(text);
    },
  );

  it("keeps interim updates and user speech out of the live region and gives errors priority", () => {
    expect(outcome({ role: "assistant", final: false, text: "Swapped" })).not.toContain("Swapped");
    expect(outcome({ role: "user", final: true, text: "Swap screenshots" })).not.toContain("Swap screenshots");
    const failure = outcome({ role: "assistant", final: true, text: "Swapped." }, "Connection failed.");
    expect(failure).toContain("Connection failed.");
    expect(failure).not.toContain("Swapped.");
  });

  it("keeps the native Orb controls clear and still announces the outcome", () => {
    const markup = renderToStaticMarkup(createElement(VoiceReviewOutcome, {
      latest: { role: "assistant", final: true, text: "Check the preview." }, nativeCollapsed: true, problem: undefined,
    }));
    expect(markup).toContain('<p class="cc-sr-only" role="status" aria-atomic="true">Check the preview.</p>');
  });
});

describe("the selected file announcement", () => {
  it.each(["en", "vi"] as const)("offers unselected files while connecting and describes how to correct a pick in %s", (locale) => {
    const markup = renderToStaticMarkup(createElement(LocaleProvider, {
      value: { locale, setLocale: () => undefined, t: (key) => CATALOGS[locale][key] },
      children: createElement(VoiceOverlay, {
        client: new GatewayClient({ baseUrl: "http://127.0.0.1:9", token: "" }),
        conversationId: "conv_files",
        selectedFiles: { attachmentIds: ["att_z", "att_a"], filenames: ["nháp.txt", "b.txt"], pickWhileSpeaking: true },
        onClose: () => undefined,
      }),
    }));
    expect(markup).toContain(CATALOGS[locale]["voice.pickFiles"]);
    expect(markup).not.toContain(CATALOGS[locale]["voice.filesPending"]);
    expect(markup.match(/aria-pressed="false" aria-disabled="true"/gu)).toHaveLength(2);
    expect(markup).toContain("<bdi>nháp.txt</bdi>");
    expect(markup).toContain("<bdi>b.txt</bdi>");
    expect(markup).not.toContain("att_z");
  });

  it.each(["en", "vi"] as const)("names the files, their count, and the single use in %s", (locale) => {
    const markup = renderToStaticMarkup(createElement(LocaleProvider, {
      value: { locale, setLocale: () => undefined, t: (key) => CATALOGS[locale][key] },
      children: createElement(VoiceOverlay, {
        client: new GatewayClient({ baseUrl: "http://127.0.0.1:9", token: "" }),
        conversationId: "conv_files",
        selectedFiles: { attachmentIds: ["att_z", "att_a"], filenames: ["nháp.txt", "b.txt"] },
        onClose: () => undefined,
      }),
    }));
    const note = /<p[^>]*data-voice-attachments="pending"[^>]*>.*?<\/p>/u.exec(markup)?.[0];
    expect(note).toContain('role="status"');
    expect(note).toContain(CATALOGS[locale]["voice.fileMany"].replace("{count}", "2"));
    expect(note).toContain("nháp.txt, b.txt");
    expect(note).toContain(CATALOGS[locale]["voice.filesPending"]);
    expect(markup).not.toContain("att_z");
    expect(markup).not.toContain("att_a");
  });
});

/**
 * What the voice screen shows when somebody speaks.
 *
 * Both functions are pure, which is why the shape of the waveform and the loudness of a frame can be
 * asserted without an audio device — the parts that need a microphone are the parts a browser test
 * covers, and the arithmetic in between is here.
 */

function constant(value: number, length = 4): Float32Array {
  return new Float32Array(length).fill(value);
}

describe("how loud one frame is", () => {
  it("reads silence as nothing", () => {
    expect(rmsLevel(constant(0))).toBe(0);
    expect(rmsLevel(new Float32Array(0))).toBe(0);
  });

  it("clamps a full-scale signal instead of reporting more than full", () => {
    expect(rmsLevel(constant(1))).toBe(1);
    expect(rmsLevel(constant(-1))).toBe(1);
  });

  it("makes ordinary speech visible rather than leaving it near zero", () => {
    // A raw RMS of quiet speech is around 0.02..0.08. Unscaled, a bar chart of that is a flat row, which
    // is indistinguishable from a microphone that is not working.
    expect(rmsLevel(constant(0.05))).toBeGreaterThan(0.15);
    expect(rmsLevel(constant(0.02))).toBeLessThan(0.2);
  });

  it("agrees between the two sample formats it is given", () => {
    // Capture arrives as floats and playback as 16-bit integers; a level that meant something different
    // per direction would show the microphone as quieter than the model.
    const floats = new Float32Array([0.5, -0.5, 0.25, -0.25]);
    const ints = new Int16Array([16384, -16384, 8192, -8192]);
    expect(rmsLevel(ints)).toBeCloseTo(rmsLevel(floats), 5);
  });

  it("prefers average loudness to peaks", () => {
    // One loud sample in an otherwise quiet frame is a click, not a word: peak metering would show it as
    // loud, which is the reading that makes a level meter useless for speech.
    const click = new Float32Array(100).fill(0);
    click[0] = 1;
    expect(rmsLevel(click)).toBeLessThan(rmsLevel(constant(0.4, 100)));
  });
});

describe("the waveform", () => {
  it("returns the number of bars the design draws", () => {
    expect(waveformBars([0, 0, 0], WAVEFORM_BARS)).toHaveLength(WAVEFORM_BARS);
    expect(waveformBars([], 5)).toHaveLength(5);
  });

  it("keeps every bar inside the row and never at zero height", () => {
    for (const level of [0, 0.01, 0.5, 1]) {
      const bars = waveformBars([level, level], WAVEFORM_BARS);
      for (const height of bars) {
        expect(height).toBeGreaterThan(0);
        expect(height).toBeLessThanOrEqual(1);
      }
    }
  });

  it("is tallest in the middle and tapers towards the ends", () => {
    // The shape is what makes it read as a waveform; a row of equal bars is a level meter.
    const bars = waveformBars([0.8, 0.8, 0.8], WAVEFORM_BARS);
    const middle = bars[Math.floor(WAVEFORM_BARS / 2)] ?? 0;
    expect(middle).toBeGreaterThan(bars[0] ?? 0);
    expect(middle).toBeGreaterThan(bars[WAVEFORM_BARS - 1] ?? 0);
  });

  it("grows when the voice gets louder", () => {
    const quiet = waveformBars([0.1, 0.1], WAVEFORM_BARS);
    const loud = waveformBars([0.9, 0.9], WAVEFORM_BARS);
    const middle = Math.floor(WAVEFORM_BARS / 2);
    expect(loud[middle] ?? 0).toBeGreaterThan(quiet[middle] ?? 0);
    // The floor is what keeps a silent microphone visible as an open one.
    expect(Math.min(...waveformBars([0, 0, 0], WAVEFORM_BARS))).toBeGreaterThan(0);
  });
});

/**
 * How a streamed answer lands on screen.
 *
 * The node sends the text so far, not a fragment to append, so an update in the middle of a sentence
 * replaces the line it belongs to. Appending would produce one line per delta - the answer as it stood a
 * moment ago, over and over.
 */
describe("folding a streamed answer into the transcript", () => {
  const partial = (text: string): VoiceTranscriptUpdate => ({ role: "assistant", text, final: false });
  const done = (text: string): VoiceTranscriptUpdate => ({ role: "assistant", text, final: true });

  it("replaces the line a non-final update belongs to", () => {
    expect(foldTranscriptUpdate([partial("Đang")], partial("Đang chuyển"))).toEqual([partial("Đang chuyển")]);
  });

  it("starts a new line once the previous one is final", () => {
    const first = [done("xong rồi")];
    expect(foldTranscriptUpdate(first, partial("câu tiếp"))).toEqual([done("xong rồi"), partial("câu tiếp")]);
  });

  it("starts a new line when the speaker changes", () => {
    const heard = [{ role: "user" as const, text: "tôi nói", final: false }];
    expect(foldTranscriptUpdate(heard, partial("và"))).toEqual([...heard, partial("và")]);
  });

  it("keeps a local progress answer after its question while the original reply is still streaming", () => {
    const request = { role: "user" as const, text: "Kiểm tra dự án", final: true };
    const question = { ...request, text: "Đến đâu rồi?" };
    const before = [request, partial("Mình đang đọc"), question];
    const status = done("Vẫn đang kiểm tra.");
    const answered = foldTranscriptUpdate(before, status);
    expect(answered).toEqual([...before, status]);
    const resumed = foldTranscriptUpdate(answered, partial("Mình đang đọc tệp."));
    expect(foldTranscriptUpdate(resumed, done("Đã kiểm tra xong."))).toEqual([...answered, done("Đã kiểm tra xong.")]);
  });

  it("keeps an early acknowledgment separate from the draft and the final answer", () => {
    const start = [{ role: "user" as const, text: "Check the project", final: true }, done("I’ll check.")];
    const draft = foldTranscriptUpdate(start, partial("The project"));
    expect(draft).toEqual([...start, partial("The project")]);
    expect(foldTranscriptUpdate(draft, done("The project builds."))).toEqual([...start, done("The project builds.")]);
  });

  it("settles the line in progress with its final, so an interim and its correction are one line, not two", () => {
    const interim = { role: "user" as const, text: "sửa lỗi stale closer trong use effect", final: false };
    const canonical = { role: "user" as const, text: "sửa lỗi stale closure trong useEffect", final: true };
    expect(foldTranscriptUpdate([done("xong rồi"), interim], canonical)).toEqual([done("xong rồi"), canonical]);
    expect(foldTranscriptUpdate([partial("Đang chuyển")], done("Đã chuyển xong."))).toEqual([done("Đã chuyển xong.")]);
  });

  it("closes the line in progress on a final without words, and shows nothing for one on its own", () => {
    expect(foldTranscriptUpdate([partial("Đang chuyển")], done(""))).toEqual([done("Đang chuyển")]);
    expect(foldTranscriptUpdate([done("xong rồi")], done(""))).toEqual([done("xong rồi")]);
  });

  it("settles the person's interim with its final even when an answer started in between", () => {
    const interim = { role: "user" as const, text: "sửa lỗi stale closer", final: false };
    const canonical = { role: "user" as const, text: "sửa lỗi stale closure", final: true };
    expect(foldTranscriptUpdate([interim, partial("Đang xem")], canonical)).toEqual([canonical, partial("Đang xem")]);
    expect(foldTranscriptUpdate([interim, partial("Đang xem")], { role: "user", text: "", final: true })).toEqual([
      { ...interim, final: true },
      partial("Đang xem"),
    ]);
  });

  it("starts a new line for a new interim rather than overwriting an earlier line of the same speaker", () => {
    const cutOff = { role: "user" as const, text: "mở file", final: false };
    expect(foldTranscriptUpdate([cutOff, done("Dạ")], { role: "user", text: "chạy test", final: false })).toEqual([
      cutOff,
      done("Dạ"),
      { role: "user", text: "chạy test", final: false },
    ]);
  });

  it("still starts a new line for a final when nothing was in progress", () => {
    expect(foldTranscriptUpdate([done("một")], done("hai"))).toEqual([done("một"), done("hai")]);
  });
});
