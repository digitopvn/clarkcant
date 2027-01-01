/**
 * Turning a spoken sentence into a widget action.
 *
 * ## The id always comes from the view
 *
 * A sentence selects among the actions the focused instance **already offers**; it never produces one. The binding id
 * that eventually gets invoked is read off the semantic view the node was sent, so a person cannot say a word and
 * cause an action the widget never published. This is the difference between voice control and a command language, and
 * it is the whole reason this resolver exists rather than the sentence being handed to a model.
 *
 * ## Why the labels and not an operation
 *
 * The plan for this phase expected the resolver to map a sentence to a `view` operation and return an action proposal.
 * The contract does not support that: an action proposal carries an `operation`, and the actions a semantic view offers
 * carry a binding id and a **label** with no operation at all. So the label is what the words are matched against -
 * which is also the only honest thing to match, because the label is the part a person can see and the part they would
 * say out loud.
 *
 * ## Nothing is guessed
 *
 * Only a sentence naming no offered action can go on to the agent's turn with the focused widget's actions as data.
 * If the speaker took back a request or left more than one choice, the session reads the reply here and stops.
 */

import { type SemanticView } from "@clarkcant/contracts";
import { normaliseIntentText } from "@clarkcant/core";

import type { SpeechLocale } from "./application/action-speech.ts";
import { hostText } from "./host-text.ts";

const PERIOD_LABELS = new Set([hostText("vi"), hostText("en")].map((text) => words(text.miniApp.bindings.periodChange)));
const PERIODS = [
  { period: "week", vi: "tuan" },
  { period: "month", vi: "thang" },
];

export interface VoiceWidgetAction {
  /** Read off the focused instance's own actions. Never invented, and never taken from the sentence. */
  actionBindingId: string;
  /** The label the person matched, so the read-back can name what is about to happen. */
  label: string;
  /** Whether the widget says this action needs a person's explicit approval. */
  requiresApproval: boolean;
  /**
   * What the words implied, which the widget's own contract then validates.
   *
   * Empty when the person named the action without saying what it should do. That is not an error here: whether the
   * operation needs an argument is the widget's business, and its refusal names what it wanted.
   */
  args: Record<string, unknown>;
}

export type VoiceWidgetActionResolution =
  | { ok: true; action: VoiceWidgetAction }
  /** A reason ends the request here. An unmatched sentence has no reason and can still go to Clark. */
  | { ok: false; say: string; focused: boolean; reason?: "withdrawn" | "ambiguous" };

/**
 * Two different refusals, kept different on purpose. "This widget offers nothing" and "I did not understand
 * which of the things it offers you meant" are different facts about the world, and answering both with one
 * sentence made them indistinguishable in a transcript - which is exactly what happened when this was built:
 * the parity journey failed and the single shared sentence could not say which branch had refused it.
 */
const NO_ACTION_SAY: Record<SpeechLocale, (offered: readonly string[]) => string> = {
  vi: (offered) => `Tui chưa rõ bạn muốn làm gì với widget đang mở. Nó đang có: ${offered.join(", ")}.`,
  en: (offered) => `I'm not sure what you want to do with the open widget. It offers: ${offered.join(", ")}.`,
};

/** The widget is open and has nothing to offer, so no sentence could have matched. */
const NO_OFFERED_ACTION_SAY: Record<SpeechLocale, string> = {
  vi: "Widget đang mở không có hành động nào để tui làm.",
  en: "The open widget has no action for me to do.",
};

const NO_FOCUSED_SURFACE: Record<SpeechLocale, string> = {
  vi: "Hiện không có widget nào đang mở, nên tui chưa có hành động nào để làm.",
  en: "No widget is open right now, so I have no action to do.",
};

export const NO_FOCUSED_SURFACE_SAY = NO_FOCUSED_SURFACE.vi;

/** The refusal when no widget is focused, in the person's language. */
export function noFocusedSurfaceSay(locale: SpeechLocale): string {
  return NO_FOCUSED_SURFACE[locale];
}

/** The refusal when the focused widget no longer offers the action a sentence named, in the person's language. */
export function actionGoneSay(locale: SpeechLocale): string {
  return locale === "vi"
    ? "Widget đang mở không còn hành động đó nữa. Bạn mở lại rồi thử lại giúp tui nhé."
    : "The open widget no longer offers that action. Open it again and try once more.";
}

// Keep punctuation for a stand-alone “no,”. A leading “no” or “không” is never permission to press.
const CORRECTION = /(?<![\p{L}\p{M}\p{N}_])(?:a khong|y (?:toi|minh|tui) la|actually|i mean|make that|no(?=[,.;!?…—]))(?![\p{L}\p{M}\p{N}_])/gu;
// “thời gian” (time) and “thôi” (never mind) share a spelling after tone folding.
const WITHDRAWAL = /(?<!\S)(?:dung|khong|thoi(?! gian)|huy(?: di)?|bo qua|bo lenh|khoi|ngung|chua|no(?: thanks)?|nope|do not|not|don t|dont|never(?: mind)?|nevermind|cancel(?: that)?|stop|scratch that|forget it|forget that)(?!\S)/u;
const ALL_WITHDRAWALS = new RegExp(WITHDRAWAL.source, "gu");

/** Ignore only the leading verb of an offered control like “Stop timer”. A package cannot hide
 * a negation by including it in its label. “Dừng” (stop) and “đừng” (don't) need the original accents. */
function withdrawn(said: string, label: string, utterance: string): boolean {
  const name = words(label);
  const stop = /^dừng(?:\s|$)/iu.test(label.normalize()) && /(?<!\p{L})dừng(?!\p{L})/iu.test(utterance.normalize());
  const verb = stop ? "dung" : /^(?:stop|cancel|huy|ngung)(?= |$)/u.exec(name)?.[0];
  const rest = verb ? ` ${said} `.replace(` ${name} `, name.slice(verb.length) + " ") : said;
  // “Dùng” means “use”. An unaccented “dung” can still be a prohibition.
  const withoutUse = utterance.normalize().replace(/(?<!\p{L})dùng(?!\p{L})/giu, " ");
  const onlyUse = !words(withoutUse).split(" ").includes("dung");
  return WITHDRAWAL.test(onlyUse ? rest.replace(/\bdung\b/gu, " ").trim() : rest);
}

/** A correction can replace a named choice only with one clear choice from the same view. */
export function resolveVoiceWidgetAction(input: {
  utterance: string;
  focused: SemanticView | undefined;
  /** The language a refusal is said in. Vietnamese when absent. */
  locale?: SpeechLocale;
}): VoiceWidgetActionResolution {
  const focused = input.focused;
  const locale = input.locale ?? "vi";
  if (focused === undefined) return { ok: false, say: NO_FOCUSED_SURFACE[locale], focused: false };
  if (focused.availableActions.length === 0) return { ok: false, say: NO_OFFERED_ACTION_SAY[locale], focused: true };

  const text = normaliseIntentText(input.utterance);
  const cues = [...text.matchAll(CORRECTION)];
  const lastCue = cues.pop();
  const previousCue = cues.at(-1);
  // Treat “no, I mean” as one correction. Preserve repeated or separated prohibitions.
  const combined = lastCue && previousCue && /^(?:actually|i mean|y (?:minh|toi|tui) la)$/u.test(lastCue[0]) &&
    !words(text.slice(previousCue.index + previousCue[0].length, lastCue.index));
  const cue = combined ? previousCue : lastCue;
  const before = cue ? words(text.slice(0, cue.index)) : "";
  const prior = cue ? choices(before, focused) : [];
  const said = words(lastCue && prior.length ? text.slice(lastCue.index + lastCue[0].length) : text);
  const matches = choices(said, focused, prior.some((action) => PERIOD_LABELS.has(words(action.label))));
  if (!matches.length && !prior.length) return { ok: false, say: offeredSay(focused, locale), focused: true };

  if (matches.length > 1) {
    const say = locale === "en"
      ? "I didn't make any changes. Which one did you mean?"
      : "Tui chưa làm gì. Bạn muốn chọn mục nào?";
    return { ok: false, reason: "ambiguous", focused: true, say };
  }

  // An unfinished correction never revives the original request. “Don't actually …” cannot
  // use “actually” to discard the prohibition, even when a label was already spoken.
  const action = matches[0];
  const retracted = prior.length > 0 && prior.every((choice) => withdrawn(before, choice.label, input.utterance));
  const indirect = prior.length && action && !action.args["period"] && !directLabel(said, words(action.label));
  if (!action || retracted || indirect || withdrawn(said, action.label, input.utterance)) {
    const say = locale === "en"
      ? "I didn't make any changes. Ask again when you're ready."
      : "Tui chưa làm gì. Bạn có thể nói lại khi sẵn sàng.";
    return { ok: false, reason: "withdrawn", focused: true, say };
  }
  return { ok: true, action };
}

function requestWords(said: string) {
  const half = Math.floor(said.length / 2);
  const once = said[half] === " " && said.slice(0, half) === said.slice(half + 1) ? said.slice(0, half) : said;
  return once.replace(/^(?:please|hay|cho (?:toi|minh|tui)) /u, "")
    .replace(/ (?:please|di|nhe|giup (?:toi|minh|tui))$/u, "");
}

function directLabel(said: string, label: string) {
  const request = requestWords(said);
  return said === label || request === label || request.replace(/^(?:press|click|tap|chon|nhan|bam|dung nut) /u, "") === label;
}

// A calendar question must not become a press, even as the first half of a correction.
// Strip withdrawal words only to recognize the request. The original still decides whether it can run.
function requestedPeriods(said: string, correcting: boolean) {
  let request = requestWords(said);
  if (WITHDRAWAL.test(request)) {
    request = request.replace(ALL_WITHDRAWALS, "").trim().replace(/ +/gu, " ").replace(/^actually /u, "");
  }
  for (const name of PERIOD_LABELS) {
    if (request.startsWith(name + " ")) request = request.slice(name.length + 1).replace(/^to /u, "");
  }
  const options = request.split(/ (?:and|or|hay|hoac|va) /u);
  const periods = new Set<string>();
  for (const [i, option] of options.entries()) {
    const en = /^(?:(?:show(?: me)?|switch to|change to|view|by) )?(?:(?:this|the) )?(week|month)(?: view)?$/u.exec(option);
    const vi = /^(?:xem (?:tong quan )?)?(?:theo (tuan|thang)|(tuan|thang) nay)$/u.exec(option);
    const name = en?.[1] ?? vi?.[1] ?? vi?.[2] ?? (i || correcting ? option : "");
    const match = PERIODS.find(({ period, vi }) => name === period || name === vi);
    if (!match) return [];
    periods.add(match.period);
  }
  return [...periods];
}

/**
 * The refusal that names what the widget does offer, rather than only saying that nothing matched.
 *
 * A person who is refused learns what they could have said instead; and a test that fails on this sentence
 * carries the offered labels in its own output, which is how the labels a view really publishes were read
 * here rather than assumed from the composition template.
 */
function offeredSay(focused: SemanticView, locale: SpeechLocale): string {
  return NO_ACTION_SAY[locale](focused.availableActions.map((action) => action.label));
}

/** Keep Unicode letters together, even when the recognizer drops tone marks or adds punctuation. */
function words(text: string): string {
  return normaliseIntentText(text).replace(/[^\p{L}\p{M}\p{N}_]+/gu, " ").trim();
}

function choices(said: string, focused: SemanticView, correctingPeriod = false): VoiceWidgetAction[] {
  const has = (phrase: string) => phrase !== "" && ` ${said} `.includes(` ${phrase} `);
  const matches: VoiceWidgetAction[] = [];
  for (const action of focused.availableActions) {
    const label = words(action.label);
    const named = has(label);
    if (PERIOD_LABELS.has(label)) {
      const periods = requestedPeriods(said, correctingPeriod);
      if (periods.length) {
        for (const period of periods) matches.push({ ...action, args: { period } });
        continue;
      }
    }
    if (named) matches.push({ ...action, args: {} });
  }
  return matches;
}

/** The sentence read back before a spoken widget action runs. */
export function describeVoiceWidgetAction(action: VoiceWidgetAction, locale: SpeechLocale = "vi"): string {
  if (locale === "en") {
    return action.requiresApproval
      ? `You want “${action.label}”. This action needs your confirmation. Do you confirm?`
      : `Doing “${action.label}” now.`;
  }
  return action.requiresApproval
    ? `Tui hiểu là bạn muốn ${action.label}. Hành động này cần bạn xác nhận. Bạn xác nhận chứ?`
    : `Tui ${action.label} nhé.`;
}

/** An approval card a spoken widget action waits on, as the voice session asks it out loud. */
export interface VoiceWidgetApproval {
  kind: "approval";
  approvalId: string;
  digest: string;
  description: string;
}

/**
 * What running a spoken widget action did.
 *
 * The node answers with the instance and the revision it landed on, because the page has to update the same state a
 * click would have updated - and it can only do that from the node's own account of what changed.
 */
export type VoiceWidgetRun =
  | {
      ok: true;
      instanceId: string;
      revision: number;
      say: string;
      /**
       * The approval card the press placed, or found already waiting, in the conversation. The session then takes the
       * person's spoken yes or no as the answer to that card, through the same decision a click on it makes; the press
       * itself never approves it.
       */
      pendingInteraction?: VoiceWidgetApproval;
    }
  | { ok: false; say: string };
