import { describe, expect, it } from "vitest";

import { formatTokenCount, latestTurnMetrics, statuslineParts } from "../src/statusline.ts";
import { THINKING_LEVELS } from "@clarkcant/contracts";

import { MESSAGES_EN, MESSAGES_VI, type MessageKey } from "../src/i18n/messages.ts";

/** The Vietnamese catalog lookup, standing in for `useT()` since these are plain-function tests. */
const t = (key: MessageKey): string => MESSAGES_VI[key];

const card = (metrics: Record<string, unknown>): { blocks: unknown[] } => ({
  blocks: [{ type: "system-card", owner: "host", metrics }],
});

describe("the statusline under the composer", () => {
  it("reads the numbers off the newest turn that reported any", () => {
    const messages = [card({ contextTokens: 1000, contextWindow: 2000 }), { blocks: [{ type: "text" }] }, card({ costUsd: 1 })];
    expect(latestTurnMetrics(messages)).toEqual({ costUsd: 1 });
  });

  it("ignores blocks that are not a status card that carried numbers", () => {
    // A card without metrics, a card that is not a card, and a block that is not an object at all.
    expect(latestTurnMetrics([{ blocks: [] }, { blocks: [null, 7, { type: "system-card" }] }])).toBeUndefined();
  });

  it("does not repeat a model already named beside the composer", () => {
    expect(statuslineParts({ model: { id: "claude-opus-5-5" }, modelNamedElsewhere: true }, t)).toEqual(["suy nghĩ: tự động"]);
  });

  it("names the model the next turn runs and its thinking level before the numbers", () => {
    expect(
      statuslineParts(
        { model: { id: "claude-opus-5-5", thinkingLevel: "high" }, metrics: { contextTokens: 12_300, contextWindow: 1_000_000 } },
        t,
      ),
    ).toEqual(["claude-opus-5-5", "suy nghĩ: high", "12k/1.00M (1%)"]);
    // A node that names no level lets the model think at its own default, which reads as auto.
    expect(statuslineParts({ model: { id: "deepseek-v4-flash" } }, t)).toEqual(["deepseek-v4-flash", "suy nghĩ: tự động"]);
  });

  it("reads an absent thinking level as auto in either language, and an explicit one as itself", () => {
    const en = (key: MessageKey): string => MESSAGES_EN[key];

    expect(statuslineParts({ model: { id: "deepseek-v4-flash" } }, en)).toEqual(["deepseek-v4-flash", "thinking: auto"]);
    expect(statuslineParts({ model: { id: "deepseek-v4-flash" } }, t)).toEqual(["deepseek-v4-flash", "suy nghĩ: tự động"]);
    // A chosen effort is shown as the effort it is, never folded into auto.
    for (const level of THINKING_LEVELS) {
      expect(statuslineParts({ model: { id: "claude-opus-5-5", thinkingLevel: level } }, en)).toEqual(["claude-opus-5-5", `thinking: ${level}`]);
      expect(statuslineParts({ model: { id: "claude-opus-5-5", thinkingLevel: level } }, t)).toEqual(["claude-opus-5-5", `suy nghĩ: ${level}`]);
    }
  });

  it("names the unset level in Settings with the words the /thinking chooser uses", () => {
    // Settings, the statusline and `/thinking` describe one state; a person who reads "thinking: auto" and opens
    // Settings → AI & Routing should find the same "Auto" there, not a different "Default".
    expect(MESSAGES_EN["settings.ai.thinking.default"]).toBe("Auto (model default)");
    expect(MESSAGES_VI["settings.ai.thinking.default"]).toBe("Tự động (mặc định của model)");
  });

  it("says how full the context is, first, because it is the number with a ceiling", () => {
    expect(statuslineParts({ metrics: { contextTokens: 12_300, contextWindow: 1_000_000 } }, t)).toEqual([
      "12k/1.00M (1%)",
    ]);
  });

  it("states the cache hit rate against the input that could have been cached", () => {
    // 750 read of 1000 total input. Counting it against output would report a rate for a quantity that was
    // never in the cache in the first place.
    expect(statuslineParts({ metrics: { cacheReadTokens: 750, inputTokens: 250 } }, t)).toEqual(["cache 75%"]);
  });

  it("leaves out what was never reported rather than printing it as zero", () => {
    // "cache 0%" and "the provider said nothing about a cache" are different facts, and only one of them is
    // true when the field is absent.
    expect(statuslineParts({ metrics: { outputTokens: 10 } }, t)).toEqual([]);
    expect(statuslineParts({}, t)).toEqual([]);
  });

  it("counts background work by state, and stays quiet when there is none", () => {
    expect(statuslineParts({ background: { running: 2, done: 1, failed: 0 } }, t)).toEqual(["nền: 2 đang chạy, 1 xong"]);
    expect(statuslineParts({ background: { running: 0, done: 0, failed: 0 } }, t)).toEqual([]);
  });

  it("passes a provider's quota line through verbatim", () => {
    expect(statuslineParts({ quota: "zen 0% r 100% w 62% m" }, t)).toEqual(["zen 0% r 100% w 62% m"]);
    expect(statuslineParts({ quota: "" }, t)).toEqual([]);
  });

  it("formats token counts so a reader can compare them at a glance", () => {
    expect(formatTokenCount(999)).toBe("999");
    expect(formatTokenCount(4_200)).toBe("4.2k");
    expect(formatTokenCount(120_000)).toBe("120k");
    expect(formatTokenCount(1_250_000)).toBe("1.25M");
  });
});
