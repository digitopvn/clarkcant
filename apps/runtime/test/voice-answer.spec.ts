import { describe, expect, it } from "vitest";

import { type Instant, MODEL_DATA_CLASS_UNAVAILABLE, type MessageBlock } from "@clarkcant/contracts";
import { modelReplyCard } from "@clarkcant/core";

import { ownedResources, preflightCommand } from "../src/preflight.ts";
import { runGuardedCommand } from "../src/run-command.ts";
import { textOfMessage } from "../src/session-search.ts";
import { accumulateAnswerText, spokenAnswer } from "../src/voice-answer.ts";
import { UNCONFINED } from "./scope-fixtures.ts";

const at = "2026-12-21T00:00:00.000Z" as Instant;

describe("the words read back after a voice turn", () => {
  it.each(["vi", "en"] as const)("keeps a real command receipt and model in search only (%s)", async (language) => {
    const cwd = process.cwd();
    const check = preflightCommand({ command: "echo Clark", cwd, resources: ownedResources([cwd]) });
    if (!check.ok || check.envelope.kind !== "command") throw new Error("Expected a local read-only command");
    const run = await runGuardedCommand({ operationId: "name", envelope: check.envelope, reach: UNCONFINED, language });
    expect(run.outcome.exitCode).toBe(0);
    const answer = run.outcome.stdout.trim();
    const note = modelReplyCard({ newId: () => "note" }, {
      text: answer, segments: [{ kind: "text", text: answer }], provider: "provider", model: "model", elapsedMs: 20,
    }, at, language);
    const metadata: MessageBlock[] = [
      { type: "reasoning", content: "private reasoning", startedAt: at },
      ...run.blocks, note,
    ];
    const blocks: MessageBlock[] = [
      { type: "text", format: "plain", content: "One name.", streaming: false },
      ...metadata,
      { type: "text", format: "markdown", content: answer, streaming: false },
    ];
    expect(spokenAnswer(blocks, language === "en")).toBe("One name.\nClark");
    expect(spokenAnswer(metadata, language === "en")).toBe(language === "en"
      ? "You can review the details in Chat." : "Bạn có thể xem chi tiết trong cuộc trò chuyện.");
    expect(spokenAnswer([note], language === "en")).toBe("");
    const indexed = textOfMessage({ blocks });
    expect(indexed).toContain(language === "en" ? "The command exited with code 0" : "Lệnh thoát với mã 0");
    expect(indexed).toContain(language === "en" ? "Answered by a model" : "Trả lời bằng model");
  });

  it("reads visual alternatives only in the absence of prose", () => {
    const visual: MessageBlock[] = [
      { type: "surface", snapshot: {
        snapshotId: "view", messageId: "reply", capturedRevision: 1, capturedAt: at,
        textAlternative: "Three files", presentationRef: "files", stale: false,
      } },
      { type: "widget-ref", instanceId: "one", displayMode: "inline", textAlternative: "Two changed" },
      { type: "artifact", artifactId: "report", label: "Report", mimeType: "text/plain", digest: "digest", sizeBytes: 400 },
    ];
    expect(spokenAnswer(visual, true)).toBe("Three files\nTwo changed\nReport");
    expect(spokenAnswer([...visual, { type: "text", format: "plain", content: "See the report.", streaming: false }], true))
      .toBe("See the report.");
  });

  it("points to a terminal without reading the command or local path", () => {
    const terminal: MessageBlock = {
      type: "terminal-session-card", owner: "host", cardId: "terminal", terminalId: "shell", title: "Console",
      createdAt: at, cwd: "/home/owner/private", prefill: "echo private",
    };
    expect(spokenAnswer([terminal], true)).toBe("You can review the details in Chat.");
  });

  it("offers a next step for a failed turn without reading the provider error or policy fields", () => {
    const blocked: MessageBlock = {
      type: "system-card", owner: "host", subject: "connection", status: "blocked", cardId: "error",
      title: "Provider failed", detail: "HTTP 503 from upstream", fields: [{ label: "Error type", value: "model-turn-failed" }],
      cancellable: false, updatedAt: at,
    };
    expect(spokenAnswer([blocked], true)).toContain("Check the details");
    expect(spokenAnswer([blocked], false)).toContain("Hãy xem chi tiết");
    expect(spokenAnswer([blocked], true)).not.toMatch(/HTTP|503|upstream|Provider|model-turn-failed/);
    const policy = { ...blocked, fields: [{ label: "Loại lỗi", value: MODEL_DATA_CLASS_UNAVAILABLE }] };
    expect(spokenAnswer([policy], false)).toContain("Chính sách dữ liệu");
  });

  it("leaves pending choices to the session even after a failed tool", () => {
    const failure: MessageBlock = { type: "evidence", kind: "exit-status", verdict: "contradicted", summary: "exit 42" };
    expect(spokenAnswer([failure], true)).toBe("A step failed. Check the details in Chat.");
    expect(spokenAnswer([failure, {
      type: "question-card", owner: "host", questionId: "retry", questionType: "confirm", voicePrompt: "Retry?",
      prompt: "Retry?", options: [], allowOther: false, status: "waiting", createdAt: at,
    }], true)).toBe("");
    expect(spokenAnswer([failure, {
      type: "approval-card", owner: "host", approvalId: "approval", operationDescription: "Edit a file",
      operationDigest: "digest", effectCategory: "local-write", expiresAt: at, decider: "user", decision: "pending",
    }], true)).toBe("");
  });
});

/**
 * The producer's half of the answer contract.
 *
 * The consumer's half lives in `voice-gateway.spec.ts`, and it passed while this was broken: that test's `answer`
 * hands over the text so far itself, which is the promise rather than the producer. Measured on a real voice session
 * before this function existed, the frames carried "M", "ình", " ch", "ư" — one fragment each — and the surface
 * replaces what it shows, so the reply appeared not to stream at all.
 */
describe("the answer of a spoken turn", () => {
  it("hands over the text so far, not the fragment that just arrived", () => {
    const seen: string[] = [];
    const emit = accumulateAnswerText((text) => seen.push(text));

    for (const fragment of ["Vâng", ", em", " đang", " trả lời"]) {
      emit({ type: "text-delta", text: fragment });
    }

    expect(seen).toEqual(["Vâng", "Vâng, em", "Vâng, em đang", "Vâng, em đang trả lời"]);
  });

  it("ignores everything that is not text, because those events belong to the conversation", () => {
    const seen: string[] = [];
    const emit = accumulateAnswerText((text) => seen.push(text));

    emit({ type: "reasoning-delta", text: "nghĩ" });
    emit({ type: "tool-start" });
    // A text event with no text is not a fragment of an answer, so it must not report an unchanged update either:
    // a surface that redraws on those spends a frame per event to show what is already there.
    emit({ type: "text-delta" });
    emit({ type: "text-delta", text: "xin chào" });

    expect(seen).toEqual(["xin chào"]);
  });
});
