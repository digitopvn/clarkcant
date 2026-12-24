import type { RecallCandidate, SceneGroup, SceneItem, SceneItemActivity, SceneItemContents, SceneItemLook } from "@clarkcant/contracts";

import { fillMessage } from "../i18n/fill-message.ts";
import type { MessageKey } from "../i18n/messages.ts";

type Translate = (key: MessageKey) => string;

/** What an item is before the node has described it, from what it points at alone. */
const LOOK_OF_TARGET: Readonly<Record<SceneItem["target"]["kind"], SceneItemLook>> = {
  widget: "app",
  artifact: "file",
  conversation: "conversation",
  task: "task",
  "background-work": "work",
  note: "note",
};

export const lookOf = (item: SceneItem, contents: SceneItemContents | undefined): SceneItemLook => contents?.look ?? LOOK_OF_TARGET[item.target.kind];
export const lookName = (look: SceneItemLook, t: Translate): string => t(`canvas.look.${look}`);

/** The first sentence of some text, short enough to be a name. */
export function firstWords(text: string, max = 60): string {
  const line = text.split(/\r?\n/).find((entry) => entry.trim() !== "")?.trim().replace(/^#+\s*/, "") ?? "";
  const sentence = /^.{8,}?[.!?…](?=\s|$)/.exec(line)?.[0] ?? line;
  if (sentence.length <= max) return sentence;
  const cut = sentence.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** What to call an item: what the person called it, its own name, the start of what it says, or what kind of thing it is. */
export function itemTitle(item: SceneItem, contents: SceneItemContents | undefined, t: Translate): string {
  if (item.title !== null) return item.title;
  if (contents?.name != null) return contents.name;
  // A note's words are on the scene itself, so they are newer than anything the node described.
  const said = item.target.kind === "note" ? item.note : contents?.summary;
  const start = firstWords(said ?? "");
  return start === "" ? lookName(lookOf(item, contents), t) : start;
}

export const groupTitle = (group: SceneGroup | undefined, t: Translate): string => group?.title ?? t("canvas.group.untitled");

/** Why an item is a card instead of what it shows, in words, or `undefined` when nothing is wrong with it. */
export function stateSentence({ state, computer }: Pick<SceneItemContents, "state" | "computer">, t: Translate): string | undefined {
  if (state === "ready") return undefined;
  return state === "elsewhere" && computer !== undefined ? fillMessage(t("canvas.state.elsewhereOn"), { computer }) : t(`canvas.state.${state}`);
}

/** How a task or background work on the canvas is going, in words, and how much that asks of the person. Work on another computer names it. */
export function activityOf(contents: SceneItemContents | undefined, t: Translate): { activity: SceneItemActivity; words: string; tone: "ok" | "warn" | "danger" | "calm" } | undefined {
  const activity = contents?.activity ?? undefined;
  if (activity === undefined) return undefined;
  const words = t(`canvas.activity.${activity}`);
  const tone = activity === "done" ? "ok" : activity === "failed" ? "danger" : activity === "waiting" || activity === "interrupted" || activity === "unsure" ? "warn" : "calm";
  return { activity, words: contents?.computer === undefined ? words : fillMessage(t("canvas.activity.on"), { activity: words, computer: contents.computer }), tone };
}

/** Everything the search reads, with what this screen last had open taking the place of when a thing last changed. */
export function recallCandidates(
  items: readonly SceneItem[],
  groups: readonly SceneGroup[],
  contents: ReadonlyMap<string, SceneItemContents>,
  visitedAt: ReadonlyMap<string, string>,
): RecallCandidate[] {
  const titles = new Map(groups.map((group) => [group.groupId, group.title]));
  return items.map((item) => {
    const entry = contents.get(item.itemId);
    return {
      itemId: item.itemId,
      title: item.title,
      groupTitle: item.groupId === null ? null : (titles.get(item.groupId) ?? null),
      look: lookOf(item, entry),
      name: entry?.name ?? null,
      summary: item.target.kind === "note" ? item.note : (entry?.summary ?? null),
      ...(entry?.headings === undefined ? {} : { headings: entry.headings }),
      conversationTitle: entry?.conversationTitle ?? null,
      usedAt: visitedAt.get(item.itemId) ?? entry?.changedAt ?? item.updatedAt,
    };
  });
}
