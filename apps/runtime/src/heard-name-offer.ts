import { type AppIntentLocale, type MessageRecord, SETTINGS_TAB_LABELS } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import { type HeardName, forgottenAt, insertHeardName, latestHeardName, latestMessages, listLearnedNames, listProjects } from "@clarkcant/storage";

import { changeName, forgetName, liveProject, writeName, type LearnedNameDeps } from "./learned-names.ts";
import { currentProjectPrompt, PROJECT_RETRY, projectPrompt, resolveProjectCorrection, soughtProjectName } from "./local-project-turn.ts";
import { ownText } from "./memory-forgetting.ts";
import { learnedNameDigest, memoryKey } from "./memory-words.ts";
import { nameKey, spokenName } from "./project-aliases.ts";
import type { NodeServices } from "./services.ts";
import { localProjectRequest } from "./tool-disclosure.ts";

/**
 * From a name that was heard wrong to one worth keeping.
 *
 * What the recognizer wrote for a project nobody has is kept for a day, on this device only. When the owner then says
 * which project they meant and the node has verified it, that spelling works in this conversation at once, and the reply
 * says how to keep it. Keeping it is always the owner's word: the offer runs out by itself.
 */

/** How long a heard spelling waits for its correction, and an unanswered offer for its answer. */
const HEARD_KEPT_MS = 24 * 60 * 60_000;
/** Messages looked back through for the request a correction belongs to. */
const CORRECTION_MESSAGES = 12;

const later = (at: string): string => new Date(Date.parse(at) + HEARD_KEPT_MS).toISOString();

export function learnedNameDeps(services: Pick<NodeServices, "runtime" | "projects">): LearnedNameDeps {
  return { projects: services.projects, principalId: services.runtime.identity.ownerPrincipalId };
}

/**
 * Keep how a project's name was heard, when the turn could not find that project.
 *
 * `heard` is the recognizer's own text. The stored message can already have been corrected by the vocabulary, and a
 * spelling taken from it would be Clark agreeing with itself.
 */
export function noteHeardName(
  deps: LearnedNameDeps, turn: { conversationId: string; messageId: string; heard: string; revision: number },
): void {
  const { projects, principalId } = deps;
  const prompt = currentProjectPrompt(projects, turn.conversationId);
  if (prompt?.scope !== PROJECT_RETRY || prompt.explicitOnly) return;
  if (latestMessages(projects.db, turn.conversationId, 2)[0]?.messageId !== turn.messageId) return;
  const sought = soughtProjectName(turn.heard)
    ?.replace(/(?: (?:giúp|hộ|cho)(?: (?:mình|tôi|tui|em|anh|chị|với))*| (?:nhé|nha|đi)| please| for me)+$/iu, "")
    .replace(/^["“']|["”']$/gu, "");
  const heard = sought === undefined ? undefined : spokenName(sought);
  if (heard === undefined) return;
  const at = projects.now();
  insertHeardName(projects.db, {
    messageId: turn.messageId, principalId, conversationId: turn.conversationId, heard, revision: turn.revision, at, expiresAt: later(at),
  });
}

/** The heard spelling this correction is about: nothing but corrections and their replies can stand between the two. */
function correctedHeardName(deps: LearnedNameDeps, conversationId: string): HeardName | undefined {
  const { projects, principalId } = deps;
  const heard = latestHeardName(projects.db, principalId, conversationId, projects.now());
  if (heard === undefined) return undefined;
  const between = (message: MessageRecord): boolean => message.role === "assistant"
    ? projectPrompt(projects, message)?.scope === PROJECT_RETRY
    : message.role === "user" && localProjectRequest(ownText(message)) === undefined;
  for (const message of latestMessages(projects.db, conversationId, CORRECTION_MESSAGES).reverse()) {
    if (message.messageId === heard.messageId) return heard;
    if (!between(message)) return undefined;
  }
  return undefined;
}

/** The host's own answer to a correction, with the corrected spelling put to use and offered. */
export function resolveCorrectionAndOffer(deps: LearnedNameDeps, input: UserMessageInput, locale: AppIntentLocale) {
  const { projects, principalId } = deps;
  const correction = resolveProjectCorrection(projects, principalId, input, locale);
  if (correction?.projectId === undefined) return correction;
  const { projectId, ...reply } = correction;
  try {
    const offer = offerName(deps, input.conversationId, projectId, locale);
    return offer === undefined ? reply : { ...reply, text: `${reply.text} ${offer}` };
  } catch (cause) {
    // The correction itself stands. Learning from it is extra and must not cost the owner their answer.
    process.stderr.write(`memory: a corrected name was not offered (${cause instanceof Error ? cause.message : String(cause)})\n`);
    return reply;
  }
}

function offerName(deps: LearnedNameDeps, conversationId: string, projectId: string, locale: AppIntentLocale): string | undefined {
  const { projects, principalId } = deps;
  const heard = correctedHeardName(deps, conversationId);
  const live = heard && liveProject(projects, projectId);
  if (heard === undefined || live === undefined) return undefined;
  // Already one of its names, or somebody else's: there is nothing to learn, or nothing safe to.
  const key = nameKey(heard.heard);
  const known = listProjects(projects.db, projects.nodeId, -1).some((project) =>
    [project.name, ...project.aliases].some((name) => nameKey(name) === key));
  if (known) return undefined;
  const removed = forgottenAt(projects.db, principalId, learnedNameDigest(heard.heard, live.name));
  // Heard before it was removed: the removal is the later word.
  if (removed !== undefined && removed >= heard.at) return undefined;
  const written = writeName(deps, {
    heard: heard.heard, projectId, scope: "conversation", conversationId, origin: "voice", state: "offered",
    expiresAt: later(projects.now()), sourceMessageId: heard.messageId, sourceRevision: heard.revision,
  });
  if (!written.ok) return undefined;
  const works = locale === "vi"
    ? `Trong cuộc trò chuyện này, “${heard.heard}” là ${live.name}.`
    : `In this conversation, “${heard.heard}” now means ${live.name}.`;
  // They removed this one before. It helps here, and nobody is asked again to keep it.
  if (removed !== undefined) return works;
  return `${works} ${locale === "vi"
    ? "Hãy nói “nhớ tên này” để dùng ở mọi cuộc trò chuyện trên máy này, hoặc “quên tên này” để bỏ."
    : "Say “remember this name” to use it in every conversation on this device, or “forget this name” to drop it."}`;
}

type NameWord = "everywhere" | "here" | "forget";

const NAME_WORDS: readonly (readonly [NameWord, RegExp])[] = [
  ["here", /^(?:please )?(?:only (?:remember|use|keep) (?:this|that) name (?:here|in this (?:chat|conversation))|(?:remember|use|keep) (?:this|that) name only (?:here|in this (?:chat|conversation)))$/u],
  ["here", /^(?:hãy )?chỉ (?:ghi nhớ|nhớ|dùng|giữ) tên (?:này|đó) (?:ở đây|trong cuộc trò chuyện này)(?: thôi)?(?: nhé| nha)?$/u],
  ["everywhere", /^(?:please )?(?:always )?(?:remember|keep) (?:this|that) name(?: everywhere| on this device| for next time)?$/u],
  ["everywhere", /^(?:hãy )?(?:ghi nhớ|nhớ|giữ) tên (?:này|đó)(?: luôn| mọi lúc| ở mọi cuộc trò chuyện| trên máy này)?(?: giúp (?:mình|tôi|tui))?(?: nhé| nha)?$/u],
  ["forget", /^(?:please )?(?:forget|drop|(?:don't|do not) (?:remember|keep|use)) (?:this|that) name$/u],
  ["forget", /^(?:hãy )?(?:quên|bỏ|đừng (?:ghi nhớ|nhớ|giữ|dùng)|không (?:ghi nhớ|nhớ|giữ)) tên (?:này|đó)(?: đi)?(?: nhé| nha)?$/u],
];

function nameWord(text: string): NameWord | undefined {
  const words = memoryKey(text).replaceAll("’", "'");
  return words.length > 80 ? undefined : NAME_WORDS.find(([, pattern]) => pattern.test(words))?.[0];
}

/** The name "this name" can mean here: the one still being offered, or else the last one learned in this conversation. */
function nameInConversation(deps: LearnedNameDeps, conversationId: string) {
  const { projects, principalId } = deps;
  const names = listLearnedNames(projects.db, principalId, projects.now()).filter((row) => row.conversationId === conversationId);
  return names.find((row) => row.state === "offered") ?? names[0];
}

/**
 * "Remember this name", "only here" and "forget this name", typed or said.
 *
 * Nothing when the words are anything else, or when this conversation has no name they could mean: "remember this name"
 * after somebody introduced a colleague is a sentence for Clark. It never runs the earlier request again.
 */
export function nameOfferTurn(
  services: Pick<NodeServices, "runtime" | "projects" | "conductor">, conversationId: string, text: string,
): Pick<UserMessageInput, "resolveAccepted"> {
  const word = nameWord(text);
  const deps = learnedNameDeps(services);
  if (word === undefined || nameInConversation(deps, conversationId) === undefined) return {};
  const en = services.conductor.locale?.(deps.principalId) === "en";
  const { nodeId } = services.runtime.identity;
  return { resolveAccepted(message) {
    const trusted = message.conversationId === conversationId && message.origin === "person" && message.authorNodeId === nodeId &&
      (message.surface === "composer" || message.surface === "voice");
    return { text: trusted ? answerNameWord(deps, word, conversationId, en) : nothingToKeep(en) };
  } };
}

function nothingToKeep(en: boolean): string {
  return en ? "Nothing changed. There is no corrected name here to keep." : "Chưa thay đổi gì. Ở đây không có tên nào vừa sửa để ghi nhớ.";
}

function answerNameWord(deps: LearnedNameDeps, word: NameWord, conversationId: string, en: boolean): string {
  const row = nameInConversation(deps, conversationId);
  if (row === undefined) return nothingToKeep(en);
  const { heard, projectName } = row;
  if (word === "forget") {
    forgetName(deps, row.nameId);
    return en ? `Forgotten. “${heard}” no longer means ${projectName}.` : `Đã quên. “${heard}” không còn là ${projectName}.`;
  }
  const changed = changeName(deps, row.nameId, { scope: word === "everywhere" ? "node" : "conversation" });
  if (!changed.ok) return en ? `Not saved. ${EN_REFUSAL[changed.reason]}` : `Chưa ghi nhớ. ${VI_REFUSAL[changed.reason]}`;
  if (word === "here") return en
    ? `Remembered for this conversation only. “${heard}” means ${projectName} here.`
    : `Đã ghi nhớ, chỉ trong cuộc trò chuyện này. Ở đây “${heard}” là ${projectName}.`;
  return en
    ? `Remembered. “${heard}” means ${projectName} in every conversation on this device. You can change this in Settings, under ${SETTINGS_TAB_LABELS.memory.en}.`
    : `Đã ghi nhớ. Trên máy này, “${heard}” là ${projectName} ở mọi cuộc trò chuyện. Bạn có thể đổi trong Cài đặt, mục ${SETTINGS_TAB_LABELS.memory.vi}.`;
}

const EN_REFUSAL = {
  missing: "That name is gone.",
  "no-project": "The project has moved, was replaced or is outside the approved folders.",
  "no-conversation": "The conversation it came from is gone.",
  "name-taken": "Another project already has that name.",
  limit: "This project already has eight names. Remove one first.",
  unclear: "That spelling cannot be used as a name.",
} as const;
const VI_REFUSAL = {
  missing: "Tên đó không còn nữa.",
  "no-project": "Dự án đã chuyển chỗ, bị thay thế hoặc nằm ngoài thư mục được phép.",
  "no-conversation": "Cuộc trò chuyện của tên này không còn nữa.",
  "name-taken": "Một dự án khác đã có tên đó.",
  limit: "Dự án đã có tám tên gọi. Hãy bỏ một tên trước.",
  unclear: "Không thể dùng cách viết đó làm tên gọi.",
} as const;
