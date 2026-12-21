import { MODEL_DATA_CLASS_UNAVAILABLE, type MessageBlock, redactSecrets } from "@clarkcant/contracts";

import { redactLocalPaths } from "./model-turn.ts";

// Cards without a spoken summary. Point to the card without reading a shell
// prompt, connection details or third-party directory entries.
const reviewInChat = new Set<MessageBlock["type"]>([
  "browser-session-card", "computer-session-card", "terminal-session-card", "marketplace-results",
  "connection-card", "reconnect-card", "task-progress-card", "task-overview-card",
  "command-card", "changelog-card", "feedback-card",
]);

/**
 * The final voice transcript and playback share the assistant's words. Search also indexes
 * receipts, evidence and provenance, none of which is part of that answer.
 */
export function spokenAnswer(blocks: readonly MessageBlock[], english: boolean): string {
  const prose = blocks.flatMap((block) => block.type === "text" ? [block.content] : []).join("\n").trim();
  if (prose) return prose;

  // The session reads the active prompt from the same card it will answer.
  if (blocks.some((block) =>
    (block.type === "approval-card" && block.decision === "pending") ||
    (block.type === "question-card" && block.status === "waiting"))) return "";

  // A failed model turn stores the provider's error in detail. Speak only what the host knows.
  for (const block of blocks) {
    if (block.type !== "system-card" || (block.status !== "blocked" && block.status !== "failed")) continue;
    if (block.fields.some(({ value }) => value === MODEL_DATA_CLASS_UNAVAILABLE)) {
      return english
        ? "I couldn't send this request under your data policy. Check the details in Chat."
        : "Chính sách dữ liệu của bạn không cho phép gửi yêu cầu này. Hãy xem chi tiết trong cuộc trò chuyện.";
    }
    return english
      ? "I couldn't finish answering. Your request is in Chat. Check the details there before trying again."
      : "Mình chưa trả lời được. Yêu cầu của bạn vẫn còn trong cuộc trò chuyện. Hãy xem chi tiết ở đó trước khi thử lại.";
  }

  // A visual can be the entire answer. Read its accessible summary, never the command,
  // paths, credentials or other fields behind it.
  const alternatives = blocks.map((block) => {
    switch (block.type) {
      case "surface": return block.snapshot.textAlternative;
      case "widget-ref": return block.textAlternative;
      case "artifact": return block.label;
      case "code-diff-card":
      case "task-summary-card": return block.summary;
      case "project-picker-card": return block.prompt;
      case "form-card": return english ? "Please fill in the form in Chat." : "Hãy điền biểu mẫu trong cuộc trò chuyện.";
      case "credential-card": return english
        ? "Open the secure prompt in Chat. Don't say your credentials aloud."
        : "Hãy mở thẻ bảo mật trong cuộc trò chuyện. Đừng đọc thông tin đăng nhập thành tiếng.";
      default: return "";
    }
  }).filter(Boolean);
  if (alternatives.length) return redactSecrets(redactLocalPaths(alternatives.join("\n")));

  if (blocks.some((block) => (block.type === "tool-activity" && block.status === "failed") ||
    (block.type === "evidence" && block.verdict === "contradicted"))) {
    return english ? "A step failed. Check the details in Chat." : "Có một bước bị lỗi. Hãy xem chi tiết trong cuộc trò chuyện.";
  }
  if (blocks.some((block) => reviewInChat.has(block.type))) {
    return english ? "You can review the details in Chat." : "Bạn có thể xem chi tiết trong cuộc trò chuyện.";
  }
  return "";
}

/**
 * The answer of a spoken turn, accumulated for the surface that is showing it.
 *
 * `answer` promises its caller the text **so far**, because the voice surface replaces what it shows with each update
 * instead of appending. A streaming turn reports **fragments**, and the gap between those two is silent: forwarding a
 * fragment as if it were the whole answer sends one fragment per frame, and the surface replaces one with the next.
 * Measured on a real session, the frames carried "M", "ình", " ch", "ư" …, so the reply appeared not to stream at all.
 *
 * Exported and tested on its own because the caller is the entry point, which no test drives. A test of the consumer's
 * side cannot catch this: it passes the text so far itself, which is the promise rather than the producer.
 */
export function accumulateAnswerText(onText: (text: string) => void): (event: { type: string; text?: string }) => void {
  let soFar = "";
  return (event) => {
    // Only text. Reasoning and tool events belong to the conversation, which is refreshed when the turn ends.
    if (event.type !== "text-delta" || typeof event.text !== "string") return;
    soFar += event.text;
    onText(soFar);
  };
}
