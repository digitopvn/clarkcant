import type { ToolDefinition } from "@clarkcant/pi-adapter";
import { foldRecallText } from "@clarkcant/contracts";
import { type Database, type GivenNote, forgottenSince, listMemoryRecords, messageById } from "@clarkcant/storage";

import { isOwnerSpeaking } from "./memory-evidence.ts";
import { notesAbout } from "./memory-forget-turn.ts";
import { ownText } from "./memory-forgetting.ts";
import { forgetRequest, saysAllOf } from "./memory-words.ts";
import { deleteMemory } from "./memory.ts";
import { toolFailure } from "./tool-outcome.ts";

/**
 * Looking at what is remembered, and taking a note away when the person asked for that.
 *
 * A turn sees the notes that fit its brief; `read_memory` is how it looks past that cap. `forget_memory` adds no
 * authority: removing a note stays the person's, so it deletes only when the message this turn answers is the owner's own
 * request to forget, and only the one note their words mean. The host already answers a message that is nothing but such a
 * request (`memory-forget-turn.ts`); this is for the request that arrives together with something else.
 */

export interface MemoryToolDeps {
  db: Database;
  principalId: string;
  nodeId: string;
  conversationId: string;
  userMessageId: () => string | undefined;
  now: () => string;
  newId: (prefix: string) => string;
  /** Told which notes the session was shown, so removing one later ends it. */
  given?: ((notes: readonly GivenNote[]) => void) | undefined;
  /** Told after a note is removed, so a session that was given it stops holding it. */
  forgotten?: (() => void) | undefined;
}

const PAGE = 20;

export function createReadMemoryTool(deps: MemoryToolDeps): ToolDefinition {
  return {
    name: "read_memory",
    label: "Xem điều đã ghi nhớ",
    description:
      "List what is remembered for this person that applies here, newest first: notes about them and notes from this " +
      "conversation. Give `query` to find notes, `offset` for the next page.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        query: { type: "string", description: "Words a note must contain." },
        offset: { type: "integer", minimum: 0 },
      },
    },
    promptSnippet: "read_memory — look up what is remembered",
    execute: async (params: Record<string, unknown>): Promise<{ text: string }> => {
      const words = typeof params.query === "string" ? foldRecallText(params.query).split(/\s+/u).filter(Boolean) : [];
      const offset = typeof params.offset === "number" && params.offset > 0 ? Math.floor(params.offset) : 0;
      const found = listMemoryRecords(deps.db, { principalId: deps.principalId })
        .filter((note) => note.scope === "node" || note.conversationId === deps.conversationId)
        .filter((note) => {
          const text = foldRecallText(note.text);
          return words.every((word) => text.includes(word));
        });
      const page = found.slice(offset, offset + PAGE);
      if (page.length === 0) return { text: `No remembered note matches (${String(found.length)} in total).` };
      deps.given?.(page.map(({ memoryId, text }) => ({ memoryId, text })));
      const rest = offset + page.length;
      return {
        text: [
          ...page.map((note) => `- [${note.memoryId}] (${note.kind}, ${note.scope}) ${note.text}`),
          ...(rest < found.length ? [`[${String(found.length - rest)} more: call again with offset ${String(rest)}]`] : []),
        ].join("\n"),
      };
    },
  };
}

export function createForgetMemoryTool(deps: MemoryToolDeps): ToolDefinition {
  const refused = (code: string, message: string): { text: string; isError: true } =>
    toolFailure({
      code, message, retryable: false,
      nextAction: "ask the person to say which note to forget, or to remove it in Settings, Memory",
    });
  return {
    name: "forget_memory",
    label: "Quên một ghi nhớ",
    description:
      "Remove one remembered note, by its id from read_memory. Works only when the person's message in this turn asks " +
      "to forget that note; otherwise nothing is removed.",
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["memoryId"],
      properties: { memoryId: { type: "string" } },
    },
    promptSnippet: "forget_memory — remove a note the person asked you to forget",
    execute: async (params: Record<string, unknown>): Promise<{ text: string; isError?: true }> => {
      const id = deps.userMessageId();
      const message = id === undefined ? undefined : messageById(deps.db, deps.conversationId, id);
      // The same trust the host's own forgetting asks for: the owner, typing or speaking on this node.
      if (message === undefined || !isOwnerSpeaking(message, deps.nodeId, deps.principalId)) {
        return refused("NOT_THE_OWNER", "Only the person can have a note removed. Nothing was forgotten.");
      }
      const request = forgetRequest(ownText(message));
      if (request === undefined) return refused("NOT_ASKED", "They did not ask to forget anything. Nothing was forgotten.");
      // One removal per request, retries included: with the meant note gone, a note that only contains the words would
      // otherwise become the single match. Read from the store, so a restarted node holds to it too.
      if (forgottenSince(deps.db, deps.principalId, message.createdAt)) {
        return refused("ALREADY_REMOVED", "A note was already removed since they asked. Nothing more was forgotten.");
      }
      const meant = notesAbout(listMemoryRecords(deps.db, { principalId: deps.principalId }), request);
      const [note] = meant;
      if (meant.length !== 1 || note === undefined || note.memoryId !== params.memoryId ||
          (!request.explicit && saysAllOf(request.about, note.text).words < 2)) {
        return refused("NOT_THAT_NOTE", "Their words do not single out that note. Nothing was forgotten.");
      }
      if (!deleteMemory(deps, deps.principalId, note.memoryId)) return refused("GONE", "That note is already gone.");
      deps.forgotten?.();
      return { text: `Forgotten: ${note.text}` };
    },
  };
}
