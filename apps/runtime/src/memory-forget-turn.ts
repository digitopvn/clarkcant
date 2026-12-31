import { SETTINGS_TAB_LABELS } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import { type MemoryRecordInput, listMemoryRecords, transaction } from "@clarkcant/storage";

import { nameOfferTurn } from "./heard-name-offer.ts";
import { deleteMemory } from "./memory.ts";
import { forgetWords } from "./memory-forgetting.ts";
import { forgetRequest, noteDigest, saysAllOf, type ForgetRequest } from "./memory-words.ts";
import type { NodeServices } from "./services.ts";

/**
 * Forgetting what Clark remembers, by saying or typing what it is about.
 *
 * Only the person can take a note away, so this is the host's and no model is asked. It removes one note when the words
 * mean exactly one, says which, and names the ones it could be when there are more. A removal cannot be taken back
 * except by saying the thing again, which is why a guess is never one.
 */

type Services = Pick<NodeServices, "runtime" | "projects" | "conductor" | "memorySessions">;
/** Notes read out when several could be meant. */
const NOTES_SAID = 3;

/** What Clark learned is kept, limited, listed or forgotten: a project's name first, and then a note. */
export function rememberedTurn(services: Services, conversationId: string, text: string): Pick<UserMessageInput, "resolveAccepted"> {
  const name = nameOfferTurn(services, conversationId, text);
  return name.resolveAccepted === undefined ? forgetNoteTurn(services, conversationId, text) : name;
}

function forgetNoteTurn(services: Services, conversationId: string, text: string): Pick<UserMessageInput, "resolveAccepted"> {
  const request = forgetRequest(text);
  if (request?.whole !== true) return {};
  const { runtime: { db, identity: { ownerPrincipalId: principalId, nodeId } }, conductor } = services;
  // "Forget about the deadline" is for Clark when no note says a word of it.
  if (!request.explicit && notesAbout(listMemoryRecords(db, { principalId }), request).length === 0) return {};
  const en = conductor.locale?.(principalId) === "en";
  return { resolveAccepted(message) {
    const trusted = message.conversationId === conversationId && message.origin === "person" && message.authorNodeId === nodeId &&
      (message.surface === "composer" || message.surface === "voice");
    if (!trusted) return { text: en ? "Nothing was forgotten." : "Chưa quên điều gì." };
    const answer = forget(services, request, principalId, en);
    services.memorySessions.refresh();
    return { text: answer };
  } };
}

/** The notes that say everything the request does. One that says exactly that comes before any that only contains it. */
export function notesAbout(notes: readonly MemoryRecordInput[], { about }: ForgetRequest): MemoryRecordInput[] {
  const exact = notes.filter((note) => noteDigest(note.text) === noteDigest(about));
  return exact.length > 0 ? exact : notes.filter((note) => saysAllOf(about, note.text).all);
}

function forget(services: Services, request: ForgetRequest, principalId: string, en: boolean): string {
  const { runtime: { db }, conductor: { now, newId } } = services;
  const found = notesAbout(listMemoryRecords(db, { principalId }), request);
  const [note] = found;
  const settings = SETTINGS_TAB_LABELS.memory;
  if (note === undefined) {
    // It was said somewhere, or it would not be asked for. What is remembered by itself later must not find it there.
    transaction(db, () => forgetWords(db, principalId, [{
      memoryId: "", principalId, conversationId: "", kind: "preference", scope: "node", text: request.about, at: now(),
    }], now()));
    return en
      ? `I have no note about that, and I will not start keeping one. What I do remember is in Settings, under ${settings.en}.`
      : `Tui không có ghi nhớ nào về điều đó, và sẽ không tự ghi nhớ. Những gì tui đang nhớ có trong Cài đặt, mục ${settings.vi}.`;
  }
  const said = found.slice(0, NOTES_SAID).map(({ text }) => `“${text}”`).join("; ");
  if (found.length > 1) {
    const more = found.length - NOTES_SAID;
    const rest = more <= 0 ? "" : en ? `, and ${String(more)} more` : `, và ${String(more)} điều khác`;
    return en
      ? `Nothing is forgotten yet. ${String(found.length)} notes could be meant: ${said}${rest}. Say more of the one you mean, or remove it in Settings, under ${settings.en}.`
      : `Chưa quên điều gì. Có ${String(found.length)} ghi nhớ giống như vậy: ${said}${rest}. Bạn nói rõ thêm điều cần quên, hoặc xóa trong Cài đặt, mục ${settings.vi}.`;
  }
  // One word of a note is little to go on, and "quên chuyện đó đi" is also how somebody is told not to mind.
  if (!request.explicit && saysAllOf(request.about, note.text).words < 2) return en
    ? `Do you want me to forget ${said}? Then say “delete the note about ${request.about}”. Nothing is forgotten yet.`
    : `Bạn muốn tui quên điều này: ${said}? Hãy nói “xóa ghi nhớ về ${request.about}”. Hiện chưa quên điều gì.`;
  if (!deleteMemory({ db, now, newId }, principalId, note.memoryId)) return en ? "That note is already gone." : "Ghi nhớ đó không còn nữa.";
  return en ? `Forgotten: ${said}. I will not bring it up again unless you tell me again.` : `Đã quên: ${said}. Tui sẽ không nhắc lại, trừ khi bạn nói lại điều đó.`;
}
