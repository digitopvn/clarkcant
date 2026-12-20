import { oneRow } from "@clarkcant/storage";

import type { SpeechLocale } from "./application/action-speech.ts";
import type { NodeServices } from "./services.ts";
import { cancellableWork } from "./work-stop-target.ts";

// Match a whole question only. A named target, correction or follow-up needs the ordinary turn.
export function asksWorkProgress(text: string): boolean {
  const words = text.normalize().trim().replace(/\s+/gu, " ").replace(/[.!?…。]+$/u, "").trimEnd()
    .replace(/^(?:hey )?clark(?: ơi)?,? /iu, "");
  return /^(?:(?:đang )?làm (?:tới|đến) đâu(?: rồi)?|(?:công việc|tiến độ) (?:thế nào|ra sao|tới đâu|đến đâu)(?: rồi)?)$/iu.test(words)
    || /^(?:how(?: is|['’]s) (?:the (?:work|task|job)|my (?:task|job)) going|what(?: is|['’]s) the (?:task |job )?status|any progress)$/iu.test(words);
}

/** Read the same live, conversation-scoped list as the work picker. Titles and tool output stay off the reader. */
export function spokenWorkProgress(
  services: Pick<NodeServices, "runtime" | "turnControl">, conversationId: string, locale: SpeechLocale,
  pending: { approval: boolean; reply: boolean },
): string {
  const en = locale === "en";
  const { db, identity } = services.runtime;
  if (!oneRow(db,
    "SELECT 1 FROM conversations JOIN conversation_authority USING (conversation_id, home_node_id) WHERE conversation_id = ? AND home_node_id = ?",
    conversationId, identity.nodeId)) {
    return en ? "I couldn't verify progress in this conversation." : "Mình chưa xác minh được tiến độ trong cuộc trò chuyện này.";
  }
  const jobs = cancellableWork(conversationId);
  const running = jobs.filter((job) => job.state === "running").length;
  const queued = jobs.filter((job) => job.state === "queued").length;
  if (running || queued) {
    const counts: string[] = [];
    if (running) counts.push(en ? (running === 1 ? "1 job is running" : `${running} jobs are running`) : `${running} việc đang chạy`);
    if (queued) counts.push(en ? (queued === 1 ? "1 job is queued" : `${queued} jobs are queued`) : `${queued} việc đang chờ`);
    return en ? counts.join(" and ") + "." : "Có " + counts.join(" và ") + ".";
  }
  if (pending.approval) return en ? "I'm waiting for your confirmation." : "Mình đang chờ bạn xác nhận.";
  if (pending.reply || services.turnControl?.running().includes(conversationId)) {
    return en ? "I'm still working on your request." : "Mình vẫn đang xử lý yêu cầu của bạn.";
  }
  return en ? "I don't see any jobs running or queued here." : "Mình không thấy việc nào đang chạy hoặc chờ trong cuộc trò chuyện này.";
}
