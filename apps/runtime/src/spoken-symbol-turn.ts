import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { QuestionOption, TurnOrigin } from "@clarkcant/contracts";
import type { UserMessageInput } from "@clarkcant/core";
import { discoverSymbolLocations, inspectSymbolLocations } from "@clarkcant/project-work";
import { latestMessages, messageById } from "@clarkcant/storage";
import type { spokenSymbolCollisions } from "@clarkcant/voice-adapters";

import { preferredAppIntentLocale } from "./app-intents.ts";
import { actionRunning, beginActionRun, endActionRun } from "./application/action-runs.ts";
import { answerQuestion, buildQuestionCard, cancelQuestion, pendingForConversation, SYMBOL_QUESTION, type InteractionDeps } from "./interactions.ts";
import { namedTimerProject, ownerProjectRequest } from "./scheduled-project-scope.ts";
import { mayReadSymbols, selectedProject, voiceProjectRetry, type VoiceProject } from "./voice-project.ts";
import type { NodeServices } from "./services.ts";
import { stopSubject } from "./work-stop-target.ts";

type Host = Pick<NodeServices, "runtime" | "conductor" | "projects">;

// Only an explicit branch or an explicit correction at the end of the sentence is unambiguous.
// In particular, an ASR fragment between two names cannot turn the last one into a correction.
export function requestedBranch(text: string, reference?: VoiceProject["reference"]) {
  const raw = text.trim().replace(/[.!?]$/u, "");
  const words = raw.normalize();
  // Allow decomposed Vietnamese grammar, but never turn a non-ASCII symbol or ref letter into ASCII (K → K).
  if (reference && raw !== words && [...raw].some((char) => !/^\w$/u.test(char) && /^\w$/u.test(char.normalize()))) return;
  if (reference && !/(?:^|\s)[\w./-]+$/u.test(raw)) return;
  // “Chi nhánh” can also name a business location. Only the project microphone pins Git branches before speech.
  const ending = (reference && /(?:^|\s)chi\s+nhánh\s+([\w./-]+)$/iu.exec(words)) ??
    /(?:^|\s)(?:(?:on|trên)\s+(?:(?:(?:the\s+)?branch|nhánh)\s+)?[\w./-]+,?\s+(?:à không|a không|no|i mean),?\s+(?:(?:on|trên)\s+)?|(?:on|trên)\s+)(?:(?:the\s+)?branch|nhánh)\s+([\w./-]+)$/iu.exec(words);
  if (!ending || /(?:^|\s)(?:branch|nhánh|trên|on|not|never|đừng|không|or|hay|hoặc)(?=\s|[,.:!?]|$)/iu.test(words.slice(0, ending.index))) return;
  return { branch: ending[1]!, request: words.slice(0, ending.index).trim() };
}

function editTarget(request: string) {
  // The Vietnamese imperative “giao” can be transcribed as its homophone “dao”. This prefix
  // is only skipped for local lookup. Never rewrite the transcript or infer an agent assignment.
  const direct = request.replace(/^(?:please|hãy)\s+/iu, "")
    .replace(/^(?:giao|dao|nhờ|ask|have)\s+[\w.-]+(?:\s+code)?\s+(?:to\s+)?/iu, "");
  return /^(?:fix|change|edit|replace|rename|update|refactor|modify|sửa|sua|thay|đổi|cập nhật)\s+(.+)$/iu.exec(direct)?.[1];
}

// A unique spelling says nothing about which branch to edit. An unknown word between
// targets is not a correction, and a source branch is not a second destination.
export function ambiguousBranchEdit(text: string): boolean {
  const words = text.normalize().trim().replace(/[.!?…]+$/u, "");
  const clauses = words.matchAll(/(?:^|[\s,])(?:(?:on|trên)\s+(?:((?:the\s+)?branch|nhánh)\s+)?|((?:the\s+)?branch|nhánh)\s+)([\w./-]+)(?=[\s,;:!?…]|$)/giu);
  const targets = [...clauses].filter((match) => {
    const prefix = words.slice(0, match.index).trim();
    return !/(?:^|[\s,])(?:from|based|based on|against|compare (?:it )?(?:to|with)|từ|dựa|dựa trên|so sánh với)(?: the)?$/iu.test(prefix);
  });
  const first = targets[0];
  const last = targets.at(-1);
  if (!first || !last || !targets.some((target) => target[1] || target[2])) return false;
  if (targets.every((target) => target[3] === first[3])) return false;
  if (targets.length === 2 && requestedBranch(words.slice(0, last.index + last[0].length))) return false;
  const request = words.slice(0, first.index).trim()
    .replace(/^clark(?:\s+ơi)?,?\s+/iu, "")
    .replace(/^(?:in (?:the )?(?:project|repository|repo)|trong dự án)\s+\S+\s+/iu, "");
  return !!editTarget(request);
}

// With a chip, accept only the edit and a single spoken identifier. Location clauses could
// contradict the selection. Do not delete them and then search the project that was left over.
export function selectedIdentifier(request: string) {
  const name = editTarget(request);
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*(?:\s+[A-Za-z0-9_]+){0,7}$/u.test(name) ||
      /(?:^|\s)(?:project|repository|repo|in|inside|within|from|for|under|at|of|trong|cua|tai|and|then|va|roi)(?:\s|$)/iu.test(name)) return;
  return name.toLowerCase().replace(/\s+/gu, "");
}

// A receipt is bound to the complete set shown, including order and the exact source revision.
export function symbolOptions(
  conversationId: string, messageId: string, content: string, projectId: string,
  observed: NonNullable<Awaited<ReturnType<typeof discoverSymbolLocations>>>, reference?: VoiceProject["reference"],
): QuestionOption[] {
  const digest = createHash("sha256").update(JSON.stringify([
    conversationId, messageId, content, projectId, observed, ...(reference ? [reference] : []),
  ])).digest("base64url");
  return observed.matches.map(({ symbol, path }, index) => ({
    id: digest + "_" + index, label: (index + 1) + ". " + symbol, description: path,
  }));
}

async function inspect(
  services: Host, conversationId: string, messageId: string, spellings: string[], cancelled?: AbortSignal, pinned?: VoiceProject,
) {
  const { runtime: { db, identity: { ownerPrincipalId } }, projects } = services;
  const invocationId = SYMBOL_QUESTION + messageId;
  const control = beginActionRun({ invocationId, conversationId });
  if (!control) return;
  const signal = cancelled ? AbortSignal.any([control.signal, cancelled]) : control.signal;
  try {
    if (signal.aborted) return;
    const message = messageById(db, conversationId, messageId);
    const first = message?.blocks[0];
    if (message?.surface !== "voice" || first?.type !== "text" || !mayReadSymbols(services, messageId)) return;
    const second = message.blocks[1];
    const reference = second?.type === "reference" && second.reference.kind === "project" ? second.reference : undefined;
    if (message.blocks.length !== (reference ? 2 : 1) ||
        (pinned && !isDeepStrictEqual(pinned.reference, reference))) return;
    const requested = requestedBranch(first.content, reference);
    if (!requested) return;
    const { branch, request } = requested;
    const folded = reference && selectedIdentifier(request);
    const expectedHead = second?.type === "reference" ? second.note : undefined;
    if (reference && (!folded || !expectedHead || (pinned && pinned.heads.get(branch) !== expectedHead))) return;
    const resolve = () => {
      if (!reference) return namedTimerProject(projects, conversationId, ownerPrincipalId, messageId);
      if (!ownerProjectRequest(projects, conversationId, ownerPrincipalId, messageId)) return;
      return selectedProject(services, reference);
    };
    const target = resolve();
    if (!target || (pinned && target.repositoryId !== pinned.repositoryId)) return;
    const input = { projectId: target.projectId, root: target.path, branch, signal };
    const observed = folded && expectedHead
      ? await discoverSymbolLocations({ ...input, folded, expectedHead })
      : await inspectSymbolLocations({ ...input, spellings });
    if (!observed || observed.repositoryId !== target.repositoryId || observed.branch !== branch || signal.aborted ||
        (reference && expectedHead !== observed.head) || !mayReadSymbols(services, messageId) || !isDeepStrictEqual(target, resolve()) ||
        !isDeepStrictEqual(latestMessages(db, conversationId, 40).findLast((row) => row.role === "user"), message)) return;
    const { matches, head } = observed;
    if (matches.length > 8 || spellings.some((name) => !matches.some((match) => match.symbol === name))) return;
    const options = symbolOptions(conversationId, messageId, first.content, target.projectId, observed, reference);
    return { options, branch, head, matches, name: target.name };
  } catch {
    return;
  } finally {
    endActionRun(invocationId);
  }
}

export function isSymbolEdit(text: string) {
  return /(?:^|\s)(?:fix|change|edit|replace|rename|update|refactor|modify|sửa|sua|thay|đổi|cập nhật)(?=\s)/iu.test(text);
}

export function spokenSymbolTurn(
  services: Host, text: string, collisions: ReturnType<typeof spokenSymbolCollisions> | undefined, signal?: AbortSignal,
  voiceProject?: VoiceProject,
): Pick<UserMessageInput, "resolveAccepted" | "referenceBlocks"> {
  const ambiguous = !voiceProject && ambiguousBranchEdit(text);
  if (!voiceProject && !ambiguous && (!collisions?.length || !isSymbolEdit(text))) return {};
  const requested = voiceProject && requestedBranch(text, voiceProject.reference);
  const note = requested && selectedIdentifier(requested.request) ? voiceProject?.heads.get(requested.branch) : undefined;
  return {
    ...(voiceProject ? { referenceBlocks: [{ type: "reference" as const, reference: voiceProject.reference, ...(note && { note }) }] } : {}),
    async resolveAccepted(message) {
      const en = preferredAppIntentLocale(services.conductor, services.runtime.identity.ownerPrincipalId) === "en";
      if (ambiguous) return { text: en
        ? "I heard more than one branch. Repeat the edit with just one branch. No work started."
        : "Mình nghe thấy nhiều tên nhánh. Hãy nói lại yêu cầu sửa với đúng một nhánh. Chưa chạy tác vụ." };
      const unclear = { text: voiceProject ? voiceProjectRetry(en) : en
        ? "I couldn't verify the spellings. Repeat the edit with one approved Git project and its exact branch. No work started."
        : "Chưa xác minh được các cách viết. Hãy nói lại yêu cầu với tên một dự án Git được phép và tên nhánh chính xác. Chưa chạy tác vụ." };
      if (!isSymbolEdit(requested?.request ?? text) || (voiceProject ? !note : collisions?.length !== 1) ||
          message.blocks[0]?.type !== "text" || message.blocks[0].content !== text) return unclear;
      const spellings = voiceProject ? [] : collisions![0]!.candidates;
      const found = await inspect(services, message.conversationId, message.messageId, spellings, signal, voiceProject);
      if (signal?.aborted) return { text: en ? "Stopped checking the names. No work started." : "Đã dừng tra tên. Chưa chạy tác vụ." };
      if (!found) return unclear;
      const { name, branch, options } = found;
      const prompt = en
        ? `Which occurrence in ${name} on branch ${branch}? Choose a number. No work has started.`
        : `Bạn muốn chọn tên nào trong ${name} trên nhánh ${branch}? Hãy chọn theo số. Chưa chạy tác vụ.`;
      const spoken = prompt + " " + options.map((o) => o.label + ", " + o.description).join(". ");
      const built = buildQuestionCard(services.conductor, {
        question: prompt, kind: "single-choice", options, voicePrompt: spoken.length <= 500 ? spoken : prompt,
      });
      if (!built.ok) return unclear;
      return { text: prompt, question: { ...built.card, questionId: SYMBOL_QUESTION + message.messageId } };
    },
  };
}

/** The voice transcript can show paths locally. The remote reader only needs the differing letters. */
export function symbolSpeech(options: readonly { label: string }[], en: boolean) {
  const names = options.map((option) => option.label.replace(/^\d\. /u, ""));
  const fallback = en ? "Check the files on the card and choose a number." : "Hãy xem các tệp trên thẻ rồi chọn theo số.";
  const first = names[0];
  if (!first || names.length !== new Set(names).size ||
      names.some((name) => !/^[a-z0-9_$]+$/iu.test(name) || name.toLowerCase() !== first.toLowerCase())) return fallback;
  const positions = [...first].flatMap((letter, i) => names.some((name) => name[i] !== letter) ? [i] : []);
  if (positions.length === 0 || positions.length > 3) return fallback;
  const choices = names.map((name, index) => {
    const differences = positions.map((i) => {
      const letter = name[i]!;
      const upper = letter === letter.toUpperCase();
      return en ? (upper ? "uppercase " : "lowercase ") + letter : "chữ " + letter + (upper ? " viết hoa" : " viết thường");
    });
    return (index + 1) + ", " + differences.join(", ");
  });
  const prompt = (en ? "Which spelling? Choose a number. " : "Bạn chọn cách viết nào? Hãy chọn theo số. ") + choices.join(". ");
  return prompt.length <= 500 ? prompt : fallback;
}

const ORDINALS = [["first", "thứ nhất", "đầu tiên"], ["second", "thứ hai"], ["third", "thứ ba"], ["fourth", "thứ tư"],
  ["fifth", "thứ năm"], ["sixth", "thứ sáu"], ["seventh", "thứ bảy"], ["eighth", "thứ tám"]];

/** Never replay the first label when ASR drops case, or accept a number buried in a correction. */
export function spokenSymbolAnswer(options: readonly { id: string }[], text: string) {
  const said = text.normalize().trim().toLowerCase().replace(/[.!?]$/u, "").replace(/^(?:chọn|chon|choose|pick)\s+/u, "");
  const place = said.replace(/^(?:the|cái|con|việc|tên)\s+/u, "").replace(/\s+(?:one|job|run|name|agent)$/u, "");
  const placed = options[ORDINALS.findIndex((forms) => forms.includes(place))];
  if (placed) return { optionIds: [placed.id] };
  const match = /^(?:(?:số|so|number|option)\s+)?(\S+)$/u.exec(said);
  if (!match) return;
  const words = [["1", "one", "một"], ["2", "two", "hai"], ["3", "three", "ba"], ["4", "four", "bốn"],
    ["5", "five", "năm"], ["6", "six", "sáu"], ["7", "seven", "bảy"], ["8", "eight", "tám"]];
  const option = options[words.findIndex((forms) => forms.includes(match[1]!))];
  return option ? { optionIds: [option.id] } : undefined;
}

/** The number of a job on the card that asks which one to stop, by itself or asked for again as in “stop the second one”. “Stop one” names none of them. */
export function spokenWorkNumber(options: readonly { id: string }[], text: string): { optionIds: string[] } | undefined {
  const subject = stopSubject(text);
  return subject !== undefined && /^(?:one|một)$/iu.test(subject) ? undefined : spokenSymbolAnswer(options, subject ?? text);
}

/** This choice narrows a reference, never permission to run an agent. */
export async function answerSymbolQuestion(
  services: Host, deps: InteractionDeps, input: {
    questionId: string; principal: { principalId: string; nodeId: string }; origin?: TurnOrigin;
    optionIds?: unknown; text?: unknown; confirmed?: unknown; viaVoice?: boolean; symbolSignal?: AbortSignal;
  },
) {
  const en = deps.language?.() === "en";
  const { questionId, principal, optionIds } = input;
  const { ownerPrincipalId, nodeId } = services.runtime.identity;
  const invalid = { ok: false as const, code: "INVALID_ANSWER", message: en
    ? "Choose one of the numbered options yourself." : "Hãy tự chọn một số trong các lựa chọn." };
  if (principal.principalId !== ownerPrincipalId || principal.nodeId !== nodeId || input.origin !== "person" ||
      !Array.isArray(optionIds) || optionIds.length !== 1 || input.text !== undefined || input.confirmed !== undefined) return invalid;
  const question = pendingForConversation(deps).find((q) => q.questionId === questionId);
  if (!question) return { ok: false as const, code: "QUESTION_CLOSED", message: en ? "This question is closed." : "Câu hỏi đã đóng." };
  const selected = question.options.findIndex((option) => option.id === optionIds[0]);
  if (selected === -1 || actionRunning(questionId)) return invalid;
  const spellings = [...new Set(question.options.map((option) => option.label.replace(/^\d\. /u, "")))];
  const current = await inspect(services, deps.conversationId, questionId.slice(SYMBOL_QUESTION.length), spellings, input.symbolSignal);
  if (input.symbolSignal?.aborted || !current || !isDeepStrictEqual(current.options, question.options)) {
    const original = messageById(services.runtime.db, deps.conversationId, questionId.slice(SYMBOL_QUESTION.length));
    const message = original?.blocks[1]?.type === "reference" ? voiceProjectRetry(en) : en
      ? "I couldn't recheck the same project, permissions and revision. Repeat the request. No work started."
      : "Chưa xác minh lại được dự án, quyền đọc và phiên bản mã. Hãy nói lại yêu cầu. Chưa chạy tác vụ.";
    cancelQuestion(deps, questionId, message);
    return { ok: false as const, code: "QUESTION_CLOSED", message };
  }
  const { symbol, path } = current.matches[selected]!;
  const target = `${symbol} · ${path} · ${current.name} · ${current.branch} (${current.head.slice(0, 12)})`;
  const note = en ? `Selected ${target}. No agent started and no files changed.`
    : `Đã chọn ${target}. Chưa giao tác vụ hay thay đổi tệp.`;
  // Store the selection and its revision together, so a failed write leaves the card open.
  const answered = answerQuestion({
    ...deps,
    append: ({ at, blocks }) => deps.append({ at, blocks: [
      { type: "text", format: "plain", content: note, streaming: false }, ...blocks,
    ] }),
  }, questionId, { optionIds, viaVoice: input.viaVoice === true });
  if (!answered.ok) return answered;
  return { ok: true as const, note };
}
