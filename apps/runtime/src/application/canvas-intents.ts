import {
  describeAppIntent,
  onlyRecalledItem,
  recallSceneItems,
  type AppIntent,
  type AppIntentKind,
  type AppIntentLocale,
  type Instant,
  type RecallCandidate,
  type SceneSnapshot,
} from "@clarkcant/contracts";
import { getPreference } from "@clarkcant/core";
import { readDefaultScene, type Database } from "@clarkcant/storage";

import { sceneContentsOf } from "./scene-contents.ts";

/**
 * Which thing on the canvas a person's words mean, as far as the node can say.
 *
 * The node knows what is on the canvas and what each thing is called; only the screen knows which of two photos the
 * person had open a moment ago. So the node checks that something answers, names it when only one thing can be meant,
 * and otherwise leaves the choice to the screen, which reads the same words with the same matcher.
 */
export interface CanvasIntentDeps {
  db: Database;
  nodeId: string;
  principalId: string;
  now: () => Instant;
}

export const isCanvasIntent = (kind: AppIntentKind): boolean => kind.startsWith("canvas.");

/** Whether the person has the canvas on. It is on until they turn it off, and then the chat answers for everything. */
export function canvasOffered(deps: Pick<CanvasIntentDeps, "db" | "principalId" | "now">): boolean {
  const record = getPreference({ db: deps.db, now: deps.now }, { principalId: deps.principalId, key: "experience.canvas", scope: "global" });
  return record?.value !== false;
}

/** What a request for the canvas is answered with while it is off: why nothing opened, and where to turn it on. */
export function canvasOffRefusal(locale: AppIntentLocale): string {
  return locale === "en"
    ? "The canvas is turned off, so I have not opened it. Everything still works here in the chat, and you can turn the canvas on in Settings › Experience."
    : "Canvas đang tắt nên tôi chưa mở. Mọi việc vẫn làm được ngay trong cuộc trò chuyện này, và bạn bật lại canvas ở Settings › Trải nghiệm.";
}

/** The canvas as the node holds it now, or `undefined` when nothing was ever put on it. */
export const canvasNow = (deps: Pick<CanvasIntentDeps, "db" | "nodeId" | "principalId">): SceneSnapshot | undefined =>
  readDefaultScene(deps.db, { homeNodeId: deps.nodeId, ownerPrincipalId: deps.principalId });

/** How each thing on the canvas can be spoken of. */
export function canvasCandidates(deps: CanvasIntentDeps, scene: SceneSnapshot | undefined = canvasNow(deps)): RecallCandidate[] {
  if (scene === undefined || scene.items.length === 0) return [];
  const contents = sceneContentsOf({ db: deps.db, nodeId: deps.nodeId, principalId: deps.principalId, at: deps.now() }, scene);
  const described = new Map(contents.items.map((entry) => [entry.itemId, entry]));
  const groups = new Map(scene.groups.map((group) => [group.groupId, group.title]));
  return scene.items.flatMap((item) => {
    const entry = described.get(item.itemId);
    if (entry === undefined) return [];
    const { look, name, summary, conversationTitle, changedAt } = entry;
    const groupTitle = item.groupId === null ? null : (groups.get(item.groupId) ?? null);
    return [{ itemId: item.itemId, title: item.title, groupTitle, look, name, summary, conversationTitle, usedAt: changedAt }];
  });
}

/** Whether anything on the canvas answers a description. */
export function canvasRecall(deps: CanvasIntentDeps): (query: string) => boolean {
  return (query) => recallSceneItems(query, canvasCandidates(deps)).length > 0;
}

export type CanvasTarget = { ok: true; intent: AppIntent; readBack: string } | { ok: false; say: string };

/** A `canvas.focus` with its words looked up, or the sentence that says nothing on the canvas answers them. */
export function resolveCanvasFocus(deps: CanvasIntentDeps, intent: AppIntent, locale: AppIntentLocale): CanvasTarget {
  const { canvasQuery, canvasItemId } = intent;
  if (canvasQuery === undefined && canvasItemId === undefined) return { ok: true, intent, readBack: describeAppIntent(intent, locale) };
  const items = canvasCandidates(deps);
  const titled = (itemId: string): string | undefined => {
    const item = items.find((entry) => entry.itemId === itemId);
    return item?.title ?? item?.name ?? undefined;
  };
  const answer = (itemId: string | undefined): CanvasTarget => {
    const title = itemId === undefined ? undefined : titled(itemId);
    const named: AppIntent = {
      kind: "canvas.focus",
      ...(canvasQuery === undefined ? {} : { canvasQuery }),
      ...(itemId === undefined ? {} : { canvasItemId: itemId as NonNullable<AppIntent["canvasItemId"]> }),
      ...(title === undefined ? {} : { canvasTitle: title }),
    };
    return { ok: true, intent: named, readBack: describeAppIntent(named, locale) };
  };
  if (canvasItemId !== undefined) {
    if (items.some((item) => item.itemId === canvasItemId)) return answer(canvasItemId);
    return { ok: false, say: locale === "en" ? "That item is no longer on the canvas." : "Mục đó không còn trên canvas nữa." };
  }
  const matches = recallSceneItems(canvasQuery ?? "", items);
  if (matches.length > 0) return answer(onlyRecalledItem(canvasQuery ?? "", matches));
  const asked = (canvasQuery ?? "").slice(0, 80);
  return {
    ok: false,
    say:
      locale === "en"
        ? `Nothing on the canvas matches “${asked}”, so I have not moved anything.`
        : `Trên canvas không có mục nào khớp “${asked}”, nên tôi chưa di chuyển gì cả.`,
  };
}

/**
 * An action on items named by their ids, checked against the canvas as it is now. One that has gone refuses the whole
 * action: doing it to the rest would be doing something else than what was asked.
 */
export function resolveCanvasItems(deps: CanvasIntentDeps, intent: AppIntent, locale: AppIntentLocale): CanvasTarget {
  const asked = [...new Set(intent.canvasItemIds ?? [])];
  const items = new Map((canvasNow(deps)?.items ?? []).map((item) => [item.itemId, item]));
  if (asked.length === 0 || asked.some((itemId) => !items.has(itemId))) {
    return {
      ok: false,
      say: locale === "en" ? "Something you meant is no longer on the canvas, so I have not changed anything." : "Có mục bạn nói tới không còn trên canvas, nên tôi chưa thay đổi gì cả.",
    };
  }
  const only = asked.length === 1 ? canvasCandidates(deps).find((entry) => entry.itemId === asked[0]) : undefined;
  const title = intent.kind === "canvas.group" ? undefined : (only?.title ?? only?.name ?? undefined);
  const named: AppIntent = { kind: intent.kind, canvasItemIds: asked, ...(title === undefined ? {} : { canvasTitle: title }) };
  return { ok: true, intent: named, readBack: describeAppIntent(named, locale) };
}
