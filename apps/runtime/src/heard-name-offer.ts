import {
  type AppIntentLocale, type MessageRecord, type NameRequest, foldRecallText, readNameRequest, saidName, SETTINGS_TAB_LABELS,
} from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import {
  type HeardName, type LearnedNameRow, forgottenAt, getLearnedName, insertHeardName, latestHeardName, latestMessages, listLearnedNames, listProjects,
} from "@clarkcant/storage";

import { changeName, forgetName, listNames, liveProject, writeName, type LearnedNameDeps } from "./learned-names.ts";
import { currentProjectPrompt, PROJECT_RETRY, projectPrompt, resolveProjectCorrection, soughtProjectName } from "./local-project-turn.ts";
import { ownText } from "./memory-forgetting.ts";
import { learnedNameDigest, visibleText } from "./memory-words.ts";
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

/** The host's reply that a name was offered in, or that answered what was said of one. Only after these is "nhớ đi" about a name. */
const NAME_REPLY = "msg_learned_name";
/** Names read out in one answer. The rest are in the settings. */
const NAMES_SAID = 5;

/** What the sentence means here: the names it is about, or a new one it spells out. */
type NameTurn =
  | { ask: "list" }
  | { ask: Exclude<NameRequest["ask"], "list">; names: LearnedNameRow[] }
  | { ask: "everywhere" | "here"; heard: string; projectId: string };

/** The name "this name" can mean here: the one still being offered, or else the last one learned in this conversation. */
function nameInConversation(names: readonly LearnedNameRow[], conversationId: string): LearnedNameRow | undefined {
  const here = names.filter((row) => row.conversationId === conversationId);
  return here.find((row) => row.state === "offered") ?? here[0];
}

/** The names spelled like this: exactly, or else as somebody writes who leaves out the marks. */
function namesCalled(names: readonly LearnedNameRow[], said: string): LearnedNameRow[] {
  const exact = names.filter((row) => saidName(row.heard) === said);
  return exact.length > 0 ? exact : names.filter((row) => foldRecallText(row.heard) === foldRecallText(said));
}

/** Whether the host's last reply here was about a corrected name. */
function justSpokenOf(deps: LearnedNameDeps, conversationId: string, name: LearnedNameRow | undefined): boolean {
  const [previous] = latestMessages(deps.projects.db, conversationId, 1);
  if (name === undefined || previous?.role !== "assistant" || previous.authorNodeId !== deps.projects.nodeId) return false;
  if (previous.messageId.startsWith(`${NAME_REPLY}_`)) return true;
  return name.state === "offered" && projectPrompt(deps.projects, previous)?.scope === PROJECT_RETRY && ownText(previous).includes(`“${name.heard}”`);
}

function nameTurn(deps: LearnedNameDeps, conversationId: string, text: string): NameTurn | undefined {
  const read = readNameRequest(visibleText(text));
  if (read === undefined) return undefined;
  const { ask } = read;
  if (ask === "list") return { ask };
  const { projects, principalId } = deps;
  const names = listLearnedNames(projects.db, principalId, projects.now());
  if (read.meant !== "called") {
    const name = nameInConversation(names, conversationId);
    return name === undefined || (read.meant === "just" && !justSpokenOf(deps, conversationId, name)) ? undefined : { ask, names: [name] };
  }
  const said = read.name ?? "";
  const called = namesCalled(names, said).filter((row) => read.project === undefined || saidName(row.projectName) === read.project);
  // Forgetting a spelling forgets it wherever it counts. Keeping it is about one name: the one here before any other.
  if (ask === "forget") return called.length === 0 ? undefined : { ask, names: called };
  const name = nameInConversation(called, conversationId) ?? called.find((row) => row.scope === "node") ?? called[0];
  if (name !== undefined) return { ask, names: [name] };
  if (read.project === undefined) return undefined;
  const meant = listProjects(projects.db, projects.nodeId, -1).filter((project) => saidName(project.name) === read.project);
  const [project] = meant;
  const heard = lettersOf(text, said);
  return project === undefined || meant.length > 1 || heard === undefined ? undefined : { ask, heard, projectId: project.projectId };
}

/** The spelled-out name in the letters it was given in. */
function lettersOf(text: string, said: string): string | undefined {
  const words = said.split(" ").map((word) => word.replace(/[^\p{L}\p{M}\p{N}]/gu, ""));
  return new RegExp(words.join("[^\\p{L}\\p{M}\\p{N}]+"), "iu").exec(visibleText(text))?.[0];
}

/**
 * What was asked about a learned name, typed or said: keep it, only here, forget it, or which ones there are.
 *
 * Nothing when the words are anything else, or when there is no name they could mean: "remember this name" after somebody
 * introduced a colleague is a sentence for Clark. It never runs the earlier request again.
 */
export function nameOfferTurn(
  services: Pick<NodeServices, "runtime" | "projects" | "conductor">, conversationId: string, text: string,
): Pick<UserMessageInput, "resolveAccepted"> {
  const deps = learnedNameDeps(services);
  const turn = nameTurn(deps, conversationId, text);
  if (turn === undefined) return {};
  const en = services.conductor.locale?.(deps.principalId) === "en";
  const { nodeId } = services.runtime.identity;
  return { resolveAccepted(message) {
    const trusted = message.conversationId === conversationId && message.origin === "person" && message.authorNodeId === nodeId &&
      (message.surface === "composer" || message.surface === "voice");
    return { messageId: deps.projects.newId(NAME_REPLY), text: trusted ? answerNameTurn(deps, turn, conversationId, message.surface === "voice" ? "voice" : "typed", en) : nothingToKeep(en) };
  } };
}

function nothingToKeep(en: boolean): string {
  return en ? "Nothing changed. There is no corrected name here to keep." : "Chưa thay đổi gì. Ở đây không có tên nào vừa sửa để ghi nhớ.";
}

function answerNameTurn(deps: LearnedNameDeps, turn: NameTurn, conversationId: string, origin: "typed" | "voice", en: boolean): string {
  if (turn.ask === "list") return namesSaid(deps, en);
  if (turn.ask === "forget") {
    const gone = turn.names.filter((row) => forgetName(deps, row.nameId));
    const [first] = gone;
    if (first === undefined) return nothingToKeep(en);
    const meant = [...new Set(gone.map((row) => row.projectName))].join(en ? " or " : " hay ");
    return en ? `Forgotten. “${first.heard}” no longer means ${meant}.` : `Đã quên. “${first.heard}” không còn là ${meant}.`;
  }
  const scope = turn.ask === "everywhere" ? "node" : "conversation";
  const changed = "names" in turn
    ? changeName(deps, turn.names[0]!.nameId, { scope, ...(scope === "conversation" && { conversationId }) })
    : writeName(deps, { heard: turn.heard, projectId: turn.projectId, scope, conversationId, origin });
  if (!changed.ok) return changed.reason === "missing" ? nothingToKeep(en) : en ? `Not saved. ${EN_REFUSAL[changed.reason]}` : `Chưa ghi nhớ. ${VI_REFUSAL[changed.reason]}`;
  const kept = getLearnedName(deps.projects.db, deps.principalId, changed.nameId, deps.projects.now());
  if (kept === undefined) return nothingToKeep(en);
  const { heard, projectName } = kept;
  if (turn.ask === "here") return en
    ? `Remembered for this conversation only. “${heard}” means ${projectName} here.`
    : `Đã ghi nhớ, chỉ trong cuộc trò chuyện này. Ở đây “${heard}” là ${projectName}.`;
  return en
    ? `Remembered. “${heard}” means ${projectName} in every conversation on this device. You can change this in Settings, under ${SETTINGS_TAB_LABELS.memory.en}.`
    : `Đã ghi nhớ. Trên máy này, “${heard}” là ${projectName} ở mọi cuộc trò chuyện. Bạn có thể đổi trong Cài đặt, mục ${SETTINGS_TAB_LABELS.memory.vi}.`;
}

function namesSaid(deps: LearnedNameDeps, en: boolean): string {
  const names = listNames(deps);
  if (names.length === 0) return en
    ? "I have not learned any names yet. When I mishear a project's name, tell me which one you meant and I will offer to remember it."
    : "Mình chưa nhớ tên nào. Khi mình nghe nhầm tên dự án, bạn chỉ cần nói tên đúng, mình sẽ hỏi có ghi nhớ không.";
  const each = names.slice(0, NAMES_SAID).map(({ heard, project, scope, state, works }) => {
    const where = works !== "yes" ? (en ? "does not work right now" : "hiện không dùng được")
      : state === "offered" ? (en ? "not kept yet" : "chưa ghi nhớ")
        : scope === "node" ? (en ? "every conversation" : "mọi cuộc trò chuyện") : (en ? "one conversation only" : "chỉ một cuộc trò chuyện");
    return en ? `“${heard}” means ${project.name} (${where})` : `“${heard}” là ${project.name} (${where})`;
  });
  const more = names.length - each.length;
  const rest = more <= 0 ? "" : en ? `, and ${String(more)} more` : `, và ${String(more)} tên khác`;
  return en
    ? `${each.join("; ")}${rest}. You can change or remove them in Settings, under ${SETTINGS_TAB_LABELS.memory.en}, or say “forget the name” and the name.`
    : `${each.join("; ")}${rest}. Bạn có thể sửa hoặc xóa trong Cài đặt, mục ${SETTINGS_TAB_LABELS.memory.vi}, hoặc nói “quên tên” kèm tên đó.`;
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
