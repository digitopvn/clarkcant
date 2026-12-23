import { type LearnedName, type MemoryLearningView, type MemoryPass, type MemoryScope, memoryFileSchema, type MemoryFile } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import type { LocaleChoice } from "../i18n/locale.ts";
import type { MessageKey } from "../i18n/messages.ts";
import { scopeLabel } from "../memory-groups.ts";

/** What the Memory tab says about checks, names and files, from the node's own facts. Pure, so it is tested without a DOM. */

type Words = (key: MessageKey) => string;

export function whenText(at: string, locale: LocaleChoice): string {
  const then = new Date(at);
  return Number.isNaN(then.getTime()) ? "" : new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(then);
}

/** A note's opening, for a sentence about it rather than the note itself: that sentence has a full stop of its own. */
export function shortened(text: string): string {
  const letters = [...text.trimEnd().replace(/(?<!\.)[.。]$/u, "")];
  return letters.length <= 80 ? letters.join("") : `${letters.slice(0, 79).join("").trimEnd()}…`;
}

/** What a change to a note or a name came to: its new words, or only where it counts now. */
export function changedText(before: string, after: { text: string; scope: MemoryScope }, key: MessageKey, t: Words): string {
  const text = shortened(after.text);
  return before === after.text
    ? fillMessage(t("settings.memory.scope.changed"), { text, scope: scopeLabel(after.scope, t) })
    : fillMessage(t(key), { text });
}

function money(costUsd: number, locale: LocaleChoice): string {
  // Less than a cent is the usual cost of a check, and "$0.00" would say it cost nothing.
  return new Intl.NumberFormat(locale, { style: "currency", currency: "USD", currencyDisplay: "narrowSymbol", maximumSignificantDigits: 2 }).format(costUsd);
}

/** How much of today's limit is used, as a share: a person has no use for the count of tokens behind it. */
export function usedTodayText(view: Pick<MemoryLearningView, "today" | "dailyTokens">, t: Words, locale: LocaleChoice): string {
  const { tokens, costUsd } = view.today;
  const share = tokens === 0 ? 0 : Math.min(1, Math.max(0.01, tokens / view.dailyTokens));
  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(share);
  return costUsd === undefined
    ? fillMessage(t("settings.memory.learning.used"), { percent })
    : fillMessage(t("settings.memory.learning.usedCost"), { percent, cost: money(costUsd, locale) });
}

/** What the last check came to, or nothing while one runs. */
export function lastPassText(pass: MemoryPass, t: Words, locale: LocaleChoice): string | undefined {
  if (pass.state === "running") return undefined;
  const when = whenText(pass.endedAt ?? pass.startedAt, locale);
  const key = pass.state === "applied" && pass.replaced > 0 ? "settings.memory.pass.replaced" : (`settings.memory.pass.${pass.state}` as const);
  const said = fillMessage(t(key), { when, kept: pass.kept, replaced: pass.replaced });
  return pass.costUsd === undefined ? said : `${said} ${fillMessage(t("settings.memory.pass.cost"), { cost: money(pass.costUsd, locale) })}`;
}

/** Where a spelling came from, in words. */
export function nameSourceText(name: LearnedName, t: Words): string {
  if (name.origin === "imported") return t("settings.memory.names.from.imported");
  const key = `settings.memory.names.from.${name.origin}` as const;
  return name.sourceTitle === undefined ? t(`${key}.untitled`) : fillMessage(t(key), { title: name.sourceTitle });
}

const REFUSALS: Readonly<Record<string, MessageKey>> = {
  MEMORY_NOT_FOUND: "settings.memory.refused.gone",
  MEMORY_UNCLEAR: "settings.memory.refused.empty",
  MEMORY_SECRET: "settings.memory.refused.secret",
  MEMORY_KNOWN: "settings.memory.refused.known",
  MEMORY_CURRENT: "settings.memory.refused.current",
  NAME_CURRENT: "settings.memory.refused.current",
  MEMORY_NO_CONVERSATION: "settings.memory.left.no-conversation",
  MEMORY_VERSION_NOT_FOUND: "settings.memory.refused.gone",
  MEMORY_VERSION_CURRENT: "settings.memory.refused.current",
  MEMORY_PROJECT_NOT_FOUND: "settings.memory.refused.gone",
  NAME_NOT_FOUND: "settings.memory.refused.gone",
  NAME_NO_PROJECT: "settings.memory.names.works.unavailable",
  NAME_NO_CONVERSATION: "settings.memory.left.no-conversation",
  NAME_NAME_TAKEN: "settings.memory.left.name-taken",
  NAME_LIMIT: "settings.memory.refused.nameLimit",
  NAME_UNCLEAR: "settings.memory.refused.nameUnclear",
  FILE_UNREADABLE: "settings.memory.refused.file",
  INVALID_SCHEMA: "settings.memory.refused.unread",
};

/** Why the node would not do it, in the person's language. A code nobody has worded yet keeps the node's own sentence. */
export function memoryRefusalText(cause: unknown, t: Words): string {
  const code = typeof cause === "object" && cause !== null && "code" in cause ? String(cause.code) : "";
  const key = Object.hasOwn(REFUSALS, code) ? REFUSALS[code] : undefined;
  if (key !== undefined) return t(key);
  return code !== "" && cause instanceof Error && cause.message !== "" ? cause.message : t("settings.memory.refused.unknown");
}

/** Read a file somebody picked. Anything that is not one of ours is refused here, before the node is asked. */
export function readMemoryFile(text: string): MemoryFile {
  const refused = Object.assign(new Error("not a file of what Clark remembers"), { code: "FILE_UNREADABLE" });
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    throw refused;
  }
  const file = memoryFileSchema.safeParse(content);
  if (!file.success) throw refused;
  return file.data;
}
