import {
  MAX_SAVED_TOOL_SOURCE_CHARS,
  type PartLocale,
  type SavedToolBinding,
  type SavedToolFieldChoice,
  type SavedToolInputPreview,
  type SavedToolPreview,
  type SavedToolPreviewRequest,
  type SavedToolSource,
  type SavedToolUnit,
  readAmount,
} from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import type { MessageKey } from "../i18n/messages.ts";

import type { WordEdits } from "./ToolWords.tsx";

/**
 * What a person has decided about new data for a tool, and the request it makes.
 *
 * Only their own decisions are kept and sent. A proposal the node made is never sent back as if the person had chosen it,
 * so a line says "your choice" only where somebody chose.
 */
export interface InputChoice {
  /** Absent takes the table the node offers; null leaves the parts that need it out. */
  sourceId?: string | null;
  fields: Readonly<Record<string, SavedToolFieldChoice>>;
  skipBlank: boolean;
}

export interface ToolDataChoices {
  inputs: Readonly<Record<string, InputChoice>>;
  words: WordEdits;
  allow: readonly string[];
}

export const NO_CHOICES: ToolDataChoices = { inputs: {}, words: {}, allow: [] };

const untouched: InputChoice = { fields: {}, skipBlank: false };
export const choiceFor = (choices: ToolDataChoices, inputId: string): InputChoice => choices.inputs[inputId] ?? untouched;

export function withInput(choices: ToolDataChoices, inputId: string, change: Partial<InputChoice>): ToolDataChoices {
  return { ...choices, inputs: { ...choices.inputs, [inputId]: { ...choiceFor(choices, inputId), ...change } } };
}

/** A field's choice changed. Another column starts afresh: what was said about the old one does not hold for it. */
export function withField(choices: ToolDataChoices, inputId: string, key: string, choice: SavedToolFieldChoice): ToolDataChoices {
  return withInput(choices, inputId, { fields: { ...choiceFor(choices, inputId).fields, [key]: choice } });
}

/** A field edit belongs to the table it was shown for. A previous preview cannot supply choices for a new table. */
export function withShownTable(choices: ToolDataChoices, { inputId, sourceId }: Pick<SavedToolInputPreview, "inputId" | "sourceId">): ToolDataChoices | undefined {
  if (sourceId === null) return undefined;
  const selected = choiceFor(choices, inputId).sourceId;
  if (selected === undefined) return withInput(choices, inputId, { sourceId });
  return selected === sourceId ? choices : undefined;
}

/** A column mapping can survive new rows. How to interpret those rows, and which to omit, is a fresh question. */
export function choicesForSources(choices: ToolDataChoices, before: readonly SavedToolSource[], after: readonly SavedToolSource[]): ToolDataChoices {
  let next = choices;
  for (const [inputId, choice] of Object.entries(choices.inputs)) {
    if (choice.sourceId === undefined || choice.sourceId === null) continue;
    const source = after.find(({ sourceId }) => sourceId === choice.sourceId);
    if (source === undefined) {
      const { [inputId]: _removed, ...inputs } = next.inputs;
      next = { ...next, inputs };
    } else if (before.find(({ sourceId }) => sourceId === choice.sourceId)?.text !== source.text) {
      const fields = Object.fromEntries(Object.entries(choice.fields).map(([key, { column }]) => [key, { column }]));
      next = withInput(next, inputId, { fields, skipBlank: false });
    }
  }
  return next;
}

export function toolDataRequest(version: number, sources: readonly SavedToolSource[], choices: ToolDataChoices): SavedToolPreviewRequest {
  const [only, ...more] = sources;
  const bindings = Object.entries(choices.inputs).flatMap(([inputId, choice]): SavedToolBinding[] => {
    // A table that was taken away since is no choice any more.
    const chosen = choice.sourceId === null || sources.some((source) => source.sourceId === choice.sourceId) ? choice.sourceId : undefined;
    const sourceId = chosen === undefined && more.length === 0 ? only?.sourceId : chosen;
    if (sourceId === undefined) return [];
    if (choice.sourceId !== undefined && choice.sourceId !== sourceId) return [{ inputId, sourceId }];
    return [{
      inputId, sourceId,
      ...(Object.keys(choice.fields).length === 0 ? {} : { fields: { ...choice.fields } }),
      ...(choice.skipBlank ? { skipBlank: true } : {}),
    }];
  });
  return {
    version,
    sources: [...sources],
    ...(bindings.length === 0 ? {} : { bindings }),
    ...(Object.keys(choices.words).length === 0 ? {} : { words: Object.entries(choices.words).map(([path, text]) => ({ path, text })) }),
    ...(choices.allow.length === 0 ? {} : { allow: [...choices.allow] }),
  };
}

/** A rate as it was typed, read the way numbers are shown to that person: "27.500" is over twenty-seven thousand in Vietnamese. */
export function readRate(text: string, locale: PartLocale): number | undefined {
  // The rate between a milligram and a tonne is written with an exponent.
  const rate = readAmount(text, locale) ?? (/^\d+(?:[.,]\d+)?e-?\d+$/iu.test(text.trim()) ? Number(text.trim().replace(",", ".")) : undefined);
  return rate !== undefined && rate > 0 && rate <= 1e12 ? rate : undefined;
}

export const sameUnit = (a: SavedToolUnit | undefined, b: SavedToolUnit | undefined): boolean =>
  a === undefined || b === undefined ? a === b
    : a.kind === "currency" ? b.kind === "currency" && a.code === b.code : b.kind === "measure" && a.symbol === b.symbol;

/** Why the tool cannot open with this data, in the person's language. */
export function reasonTexts({ reasons = [] }: Pick<SavedToolPreview, "reasons">, t: (key: MessageKey) => string): string[] {
  return reasons.flatMap((reason) => {
    // Without a name there is nothing to add to the line above it, which says that the tool cannot open.
    if (reason.kind === "cannot-show" && reason.what === undefined) return [];
    const [first = "", second = ""] = "units" in reason ? reason.units : [];
    return fillMessage(t(`savedTools.reason.${reason.kind}`), {
      what: ("what" in reason && reason.what) || "", value: "value" in reason ? reason.value : "", first, second,
    });
  });
}

/** What in the data itself stops an input. There is nothing to choose: the data has to be changed and matched again. */
export type DataBlocker = { inputId: string; label: string } & (
  | { kind: "over-limit"; max: number; extra: number }
  | { kind: "no-rows" }
  | { kind: "unreadable" }
);

export function dataBlockers(preview: SavedToolPreview): DataBlocker[] {
  return preview.inputs.flatMap((input): DataBlocker[] => {
    if (input.ready || input.leftOut || input.sourceId === null) return [];
    const at = { inputId: input.inputId, label: input.label };
    if (preview.sources.find((source) => source.sourceId === input.sourceId)?.problem !== undefined) return [{ ...at, kind: "unreadable" }];
    const rows = input.rowCount - (input.skipBlank ? input.blankRows : 0);
    if (input.overLimit > 0) return [{ ...at, kind: "over-limit", max: rows - input.overLimit, extra: input.overLimit }];
    return rows === 0 ? [{ ...at, kind: "no-rows" }] : [];
  });
}

/** How many things the person still has to choose: every open issue, and every input with no data chosen. */
export function openQuestions(preview: SavedToolPreview): number {
  const blocked = new Set(dataBlockers(preview).map((blocker) => blocker.inputId));
  return preview.inputs.reduce((count, input) => {
    if (input.ready) return count;
    const issues = input.fields.reduce((sum, field) => sum + field.issues.length, 0);
    return count + (issues > 0 || blocked.has(input.inputId) ? issues : 1);
  }, 0);
}

/** What the mapping comes to: how many of the tool's columns have data that fits, and the ones that wait for an answer. */
export function fitOf(preview: SavedToolPreview): { fits: number; total: number; open: { inputId: string; key: string; label: string }[] } {
  const used = preview.inputs.filter((input) => !input.leftOut);
  const fields = used.flatMap((input) => input.fields.map((field) => ({ inputId: input.inputId, field })));
  return {
    fits: fields.filter(({ field }) => field.column !== null && field.issues.length === 0).length,
    total: fields.length,
    open: fields.filter(({ field }) => field.issues.length > 0).map(({ inputId, field }) => ({ inputId, key: field.key, label: field.label })),
  };
}

export type ReadFile = { ok: true; text: string } | { ok: false; why: "tooLarge" | "notText" };

/** A picked file as text, refused before it is read when it is larger than a tool takes at once. */
export async function readDataFile(file: Blob, limit = MAX_SAVED_TOOL_SOURCE_CHARS): Promise<ReadFile> {
  // A character is one to four bytes, so a file over four times the limit cannot be under it once read.
  if (file.size > limit * 4) return { ok: false, why: "tooLarge" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return { ok: false, why: "notText" };
  }
  return text.length > limit ? { ok: false, why: "tooLarge" } : text.includes("\0") ? { ok: false, why: "notText" } : { ok: true, text };
}

/** The choices without those about a column the data no longer has, or the same object when there are none. */
export function withoutLostColumns(choices: ToolDataChoices, preview: SavedToolPreview): ToolDataChoices {
  const columns = new Map(preview.sources.map((source) => [source.sourceId, new Set(source.columns.map((column) => column.name))]));
  let next = choices;
  for (const input of preview.inputs) {
    const has = columns.get(input.sourceId ?? "");
    const { fields } = choiceFor(choices, input.inputId);
    const held = Object.entries(fields).filter(([, choice]) => choice.column === null || has === undefined || has.has(choice.column));
    if (held.length < Object.keys(fields).length) next = withInput(next, input.inputId, { fields: Object.fromEntries(held) });
  }
  return next;
}
