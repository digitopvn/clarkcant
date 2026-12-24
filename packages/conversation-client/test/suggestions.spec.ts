import { describe, expect, it } from "vitest";

import { type Suggestion } from "@clarkcant/contracts";

import { type GatewayClient } from "../src/api.ts";
import { fetchSuggestions, suggestedConversationId } from "../src/suggestions.ts";

/**
 * Asking the node what to offer, and what happens when it cannot say.
 *
 * The tests are mostly about failure, because that is the interesting half: a suggestion list is a convenience,
 * and a convenience that can stop the app from opening is not one. Every way of failing to ask ends the same way
 * here - nothing - which is what lets the caller draw its own chips without a second failure mode.
 */

function clientWhose(answer: () => Promise<Suggestion[]>): GatewayClient {
  return { suggestions: answer } as unknown as GatewayClient;
}

const SUGGESTION: Suggestion = {
  suggestionId: "sug_conversation_convone",
  label: "Mở lại cuộc trò chuyện gần nhất",
  text: "Cho tui xem lại cuộc trò chuyện gần nhất",
  source: "conversation",
  sourceLabel: "tiếp tục từ chỗ đã dừng",
  at: "2026-09-19T12:00:00.000Z",
} as Suggestion;

describe("a node that cannot answer", () => {
  it("a node that cannot answer leaves the screen alone", async () => {
    const client = clientWhose(async () => {
      throw new Error("the node is not there");
    });

    expect(await fetchSuggestions(client)).toEqual([]);
  });

  it("a node that answers with nothing gets nothing, and that is not an error", async () => {
    expect(await fetchSuggestions(clientWhose(async () => []))).toEqual([]);
  });
});

describe("a node that answers", () => {
  it("what the node offers is passed through unchanged", async () => {
    const offered = await fetchSuggestions(clientWhose(async () => [SUGGESTION]));
    expect(offered).toEqual([SUGGESTION]);
  });

  it("the source label travels with the suggestion, because a chip shows why it is there", async () => {
    const offered = await fetchSuggestions(clientWhose(async () => [SUGGESTION]));
    expect(offered[0]?.sourceLabel).toBe("tiếp tục từ chỗ đã dừng");
    // The node still supplies text for compatibility with other clients.
    expect(offered[0]?.text).toContain("cuộc trò chuyện gần nhất");
  });
});

describe("the recent conversation offered by the node", () => {
  const offer = { ...SUGGESTION, ref: "conv_one" };

  it("matches the exact identity even when the display text has been translated", () => {
    expect(suggestedConversationId(offer, [{ ...offer, label: "Reopen the last conversation" }])).toBe("conv_one");
  });

  it("never infers an id from the words, the suggestion id or another kind of reference", () => {
    expect(suggestedConversationId(SUGGESTION, [SUGGESTION])).toBeUndefined();
    for (const ref of ["task_one", " one ", "conv_../other", "conv_"]) {
      const invalid = { ...offer, ref };
      expect(suggestedConversationId(invalid, [invalid])).toBeUndefined();
    }
    for (const source of ["task", "pin", "memory", "project"] as const) {
      const other = { ...offer, source };
      expect(suggestedConversationId(other, [other])).toBeUndefined();
    }
  });

  it("rejects withdrawn, changed, duplicated and ambiguous offers", () => {
    const changed = { ...offer, ref: "conv_two" };
    const renamed = { ...offer, suggestionId: "sug_other" } as Suggestion;
    expect(suggestedConversationId(offer, [])).toBeUndefined();
    expect(suggestedConversationId(offer, [changed])).toBeUndefined();
    expect(suggestedConversationId(offer, [renamed])).toBeUndefined();
    expect(suggestedConversationId(offer, [offer, offer])).toBeUndefined();
    expect(suggestedConversationId(offer, [offer, renamed])).toBeUndefined();
    expect(suggestedConversationId(offer, [offer, { ...changed, source: "task" }])).toBeUndefined();
  });
});
