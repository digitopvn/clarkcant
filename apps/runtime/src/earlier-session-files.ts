import { readFileSync } from "node:fs";

import { type Database, nameSessionConversation, sessionFilesOfNobody, wordsSaidSince } from "@clarkcant/storage";

import { isWithinRoot } from "./path-roots.ts";
import { sessionsDirectory } from "./session-store.ts";

/** How long a message can wait for the turn that answers it. */
const WAITS_AT_MOST_MS = 24 * 60 * 60 * 1000;

interface Prompt {
  at: number;
  text: string;
}

/** What a session was asked, in its own file's words. A line that is not whole is skipped, and so is a file that is gone. */
function promptsOf(path: string): Prompt[] {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  return raw.split("\n").flatMap((line) => {
    try {
      const entry = JSON.parse(line) as { timestamp?: string; message?: { role?: string; content?: string | { type?: string; text?: string }[] } } | null;
      if (entry?.message?.role !== "user") return [];
      const { content } = entry.message;
      const text = typeof content === "string" ? content : (content ?? []).find((part) => part.type === "text")?.text;
      const at = Date.parse(entry.timestamp ?? "");
      return text === undefined || Number.isNaN(at) ? [] : [{ at, text: text.trimStart() }];
    } catch {
      return [];
    }
  });
}

/**
 * Name this conversation on the session files that were written before a file said whose it was.
 *
 * A prompt opens with the message it answers, so a file is this conversation's when the messages last said before its
 * prompts, in the same words, are this conversation's and nobody else's. One that matches nothing, or two conversations,
 * is left as it is: whose it is cannot be told.
 */
export function nameEarlierSessionFiles(deps: { db: Database; dataDir: string }, conversation: { conversationId: string; createdAt: string }): void {
  const root = sessionsDirectory(deps.dataDir);
  const files = sessionFilesOfNobody(deps.db, conversation.createdAt).filter((file) => isWithinRoot(root, file.path));
  if (files.length === 0) return;
  // Newest first, so the first match is the last time it was said.
  const said = wordsSaidSince(deps.db, new Date(Date.parse(conversation.createdAt) - WAITS_AT_MOST_MS).toISOString())
    .map((message) => ({ ...message, at: Date.parse(message.at), text: message.text.trim() }));
  for (const file of files) {
    const owners = new Set(promptsOf(file.path).flatMap((prompt) => {
      const answered = said.find((message) => message.at <= prompt.at && prompt.at - message.at <= WAITS_AT_MOST_MS
        && (prompt.text === message.text || prompt.text.startsWith(`${message.text}\n\n`)));
      return answered === undefined ? [] : [answered.conversationId];
    }));
    if (owners.size === 1 && owners.has(conversation.conversationId)) nameSessionConversation(deps.db, file.sessionId, conversation.conversationId);
  }
}
