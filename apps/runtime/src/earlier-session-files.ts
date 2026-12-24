import { readFileSync } from "node:fs";

import { type Database, nameSessionConversation, sessionFilesOfNobody, wordsSaidSince } from "@clarkcant/storage";

import { sessionFileHere } from "./session-store.ts";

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
 * A prompt opens with the message it answers, so a file is this conversation's when no other one said all of its prompts
 * in the same words shortly before them. Which of two said them last does not tell: a message can wait while another
 * conversation's is answered. A file that matches nothing, or two conversations, is left as it is: whose it is cannot be
 * told.
 */
export function nameEarlierSessionFiles(deps: { db: Database; dataDir: string }, conversation: { conversationId: string; createdAt: string }): void {
  const files = sessionFilesOfNobody(deps.db, conversation.createdAt);
  if (files.length === 0) return;
  const said = wordsSaidSince(deps.db, new Date(Date.parse(conversation.createdAt) - WAITS_AT_MOST_MS).toISOString())
    .map((message) => ({ ...message, at: Date.parse(message.at), text: message.text.trim() }));
  for (const file of files) {
    const saidBy = promptsOf(sessionFileHere(deps.dataDir, file.path)).map((prompt) => new Set(said
      .filter((message) => message.at <= prompt.at && prompt.at - message.at <= WAITS_AT_MOST_MS
        && (prompt.text === message.text || prompt.text.startsWith(`${message.text}\n\n`)))
      .map((message) => message.conversationId))).filter((conversations) => conversations.size > 0);
    const owners = [...(saidBy[0] ?? [])].filter((conversationId) => saidBy.every((conversations) => conversations.has(conversationId)));
    if (owners.length === 1 && owners[0] === conversation.conversationId) nameSessionConversation(deps.db, file.sessionId, conversation.conversationId);
  }
}
