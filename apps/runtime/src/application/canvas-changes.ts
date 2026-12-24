import { randomUUID } from "node:crypto";

import {
  CANVAS_STEPS_MAX,
  canvasChangeStepSchema,
  type CanvasChangeStep,
  type SceneItem,
} from "@clarkcant/contracts";

import { canvasCandidates, canvasDirectory, canvasNow, type CanvasIntentDeps } from "./canvas-intents.ts";

/**
 * What Clark asks to do on the canvas, checked whole against the canvas as it is now.
 *
 * Nothing is done unless every step can be: a request carried out by half is worse than one that is asked about. So one
 * thing that is not there, one that is pinned and would have to move, or one field that says nothing refuses all of it,
 * and the answer is for Clark: which step, what is wrong with it, and what is there to choose from.
 */
export type CanvasChange = { ok: true; steps: CanvasChangeStep[] } | { ok: false; say: string };

/** What a list of what is there is followed by. */
export const CANVAS_LIST_SAY =
  "The number is the one the person sees beside it. Use only these ids. If the person's words could mean two or more of them, change nothing: name those and ask which. If none fits, say so.";

const refused = (say: string): CanvasChange => ({ ok: false, say: `Nothing was changed. ${say}` });
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** `item:sitem_1`, as a thing that was pointed at is named, is the same as `sitem_1`. */
const idOf = (value: unknown): unknown => (typeof value === "string" ? value.trim().replace(/^(?:item|group):/, "") : value);

export function resolveCanvasChange(deps: CanvasIntentDeps, asked: unknown): CanvasChange {
  const raw: unknown[] = Array.isArray(asked) ? asked : isRecord(asked) ? [asked] : [];
  if (raw.length === 0 || raw.length > CANVAS_STEPS_MAX) return refused(`canvas.change needs canvasSteps: 1 to ${String(CANVAS_STEPS_MAX)} steps, in the order they are to be done.`);
  /** What will be there as each step begins, in the order it is on the canvas. */
  const there = new Map<string, Pick<SceneItem, "groupId" | "pinned" | "target">>((canvasNow(deps)?.items ?? []).map((item) => [item.itemId, item]));
  const candidates = canvasCandidates(deps);
  const called = (id: string): string => {
    const item = candidates.find((entry) => entry.itemId === id);
    return `“${(item?.title ?? item?.name ?? id).slice(0, 80)}”`;
  };
  const list = (): string => {
    const directory = canvasDirectory(deps, undefined, { places: true });
    return directory === undefined ? "There is nothing on the canvas." : `${directory}\n${CANVAS_LIST_SAY}`;
  };
  let written: string | undefined;

  /** The things one name stands for, or nothing when it stands for none. */
  const standsFor = (value: unknown): string[] | undefined => {
    const id = idOf(value);
    if (typeof id !== "string") return undefined;
    if (id === "all") return [...there.keys()];
    if (id === "new") return written === undefined ? undefined : [written];
    if (there.has(id)) return [id];
    const [, kind, of] = /^(widget|artifact):([^/]+)$/.exec(id) ?? [];
    const among = [...there].filter(([, { groupId, target }]) =>
      groupId === id || (kind === "widget" && target.kind === "widget" && target.instanceId === of) || (kind === "artifact" && target.kind === "artifact" && target.artifactId === of));
    return among.length === 0 ? undefined : among.map(([itemId]) => itemId);
  };
  const one = (value: unknown): unknown => standsFor(value)?.[0] ?? idOf(value);

  const steps: CanvasChangeStep[] = [];
  for (const [at, step] of raw.entries()) {
    const where = `Step ${String(at + 1)}${isRecord(step) && typeof step.do === "string" ? ` (${step.do.slice(0, 20)})` : ""}`;
    if (!isRecord(step)) return refused(`${where} must be an object with do.`);
    const { except, ...said } = step;
    let everything = false;
    if (said.items !== undefined) {
      const named = Array.isArray(said.items) ? said.items : [said.items];
      everything = named.some((value) => idOf(value) === "all");
      const found = named.map(standsFor);
      const lost = named.filter((_, index) => found[index] === undefined);
      if (lost.length > 0) return refused(`${where}: ${lost.map((value) => JSON.stringify(value)).join(", ").slice(0, 200)} is not on the canvas. ${list()}`);
      const without = new Set((Array.isArray(except) ? except : except === undefined ? [] : [except]).flatMap((value) => standsFor(value) ?? [String(value)]));
      const missing = [...without].filter((id) => !there.has(id));
      if (missing.length > 0) return refused(`${where}: ${missing.join(", ").slice(0, 200)} in except is not on the canvas. ${list()}`);
      said.items = [...new Set(found.flatMap((ids) => ids ?? []))].filter((id) => !without.has(id));
      if ((said.items as string[]).length === 0) return refused(there.size === 0 ? "There is nothing on the canvas." : `${where}: that leaves nothing to do it to.`);
    }
    // A name for several things is not one of them. Only a group is renamed as itself.
    const renamesGroup = said.do === "rename" && [...there.values()].some(({ groupId }) => groupId === idOf(said.item));
    const many = [said.do === "note" || renamesGroup ? undefined : said.item, said.beside].find((value) => (standsFor(value)?.length ?? 0) > 1);
    if (many !== undefined) return refused(`${where}: ${JSON.stringify(many).slice(0, 200)} is several things, and this takes one. ${list()}`);
    if (said.do === "note") said.item = `sitem_${randomUUID().replaceAll("-", "")}`;
    // A group is renamed by its own id. Anything else is done to things.
    else if (said.item !== undefined) said.item = renamesGroup ? idOf(said.item) : one(said.item);
    if (said.beside !== undefined) said.beside = one(said.beside);

    const parsed = canvasChangeStepSchema.safeParse(said);
    if (!parsed.success) return refused(`${where}: ${parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`.trim()).join("; ").slice(0, 400)}.`);
    const next = parsed.data;
    const single = [...("item" in next && next.do !== "note" ? [next.item as string] : []), ...("beside" in next && next.beside !== undefined ? [next.beside as string] : [])];
    const gone = single.find((id) => !there.has(id) && ![...there.values()].some(({ groupId }) => groupId === id));
    if (gone !== undefined) return refused(`${where}: ${JSON.stringify(gone)} is not on the canvas. ${list()}`);
    if ("beside" in next && next.do === "move" && next.beside !== undefined && next.items.includes(next.beside)) return refused(`${where}: a thing cannot go beside itself.`);

    if (next.do === "move" || next.do === "size") {
      const held = next.items.filter((id) => there.get(id)?.pinned === true);
      // "Everything" is everything that can be moved. One that was named and stays where it is, is not what was asked.
      if (everything && held.length < next.items.length) next.items = next.items.filter((id) => !held.includes(id));
      else if (held.length > 0) {
        return refused(`${where}: ${held.slice(0, 5).map(called).join(", ")} is pinned, so it keeps its place and size. Tell the person, or unpin it in a step before this one when they asked for that.`);
      }
    }
    if (next.do === "ungroup" && next.items.every((id) => there.get(id)?.groupId === null)) return refused(`${where}: none of these is in a group. ${list()}`);

    if (next.do === "remove") for (const id of next.items) there.delete(id);
    else if (next.do === "pin" || next.do === "unpin") for (const id of next.items) there.set(id, { ...there.get(id)!, pinned: next.do === "pin" });
    else if (next.do === "group" || next.do === "ungroup") for (const id of next.items) there.set(id, { ...there.get(id)!, groupId: next.do === "group" ? ("grouped" as SceneItem["groupId"]) : null });
    else if (next.do === "note") there.set((written = next.item), { groupId: null, pinned: false, target: { kind: "note" } });
    steps.push(next);
  }
  return { ok: true, steps };
}
