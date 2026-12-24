import { LENS_NUMBER_MAX } from "@clarkcant/contracts";

import { isSeen } from "../visibility.ts";
import { CANVAS_CHROME, type SemanticBounds } from "../canvas/semantic-bounds.ts";
import type { LensArea } from "./lens-areas.ts";

/** Something on the screen that can have a number. */
export interface LensThing {
  ref: string;
  kind: string;
  label: string;
  itemId: string | null;
  /** The revision of what is said here. Where it stands is not part of it: a thing that moved is the same thing. */
  revision: number | null;
  /** When the widget it shows last changed, where the canvas knows. */
  changedAt: string | null;
  rect: { x: number; y: number; width: number; height: number };
  /** The picture or other plain area it shows. A grid can go over that. */
  area?: LensArea | undefined;
}

/** What the canvas knows about an item that its card does not say. */
export interface LensItem {
  title: string;
  revision: number;
  changedAt: string | null;
}

export interface LensScreen {
  things: LensThing[];
  /** Whether there was more than there are numbers for. */
  cropped: boolean;
  /** Areas that are only a picture to the page: a framed site, a drawing. Nothing inside them can be numbered. */
  plain: number;
  /** Work and questions are listed, as on a phone. They are opened by a tap and get no numbers. */
  work?: boolean;
}

const WHOLE = new Set(["item", "group", "widget", "artifact"]);

/**
 * What is on the screen, in the order it is numbered: first what is inside widgets, by the order of the items they are
 * on, then the things themselves. A canvas item stands for the widget on it, so nothing gets two numbers.
 *
 * With more parts than there are numbers, only whole things are numbered. No picture is taken and no model is asked.
 */
export function lensThings(bounds: readonly SemanticBounds[], order: readonly string[], itemOf: (itemId: string) => LensItem | undefined): Pick<LensScreen, "things" | "cropped"> {
  const place = new Map(order.map((itemId, index) => [itemId, index]));
  const inOrder = (some: SemanticBounds[]): SemanticBounds[] =>
    some.map((entry, at) => ({ entry, at, on: entry.itemId === null ? order.length : (place.get(entry.itemId) ?? order.length) })).sort((a, b) => a.on - b.on || a.at - b.at).map(({ entry }) => entry);
  const parts = inOrder(bounds.filter((entry) => !WHOLE.has(entry.kind)));
  const whole = inOrder(bounds.filter((entry) => WHOLE.has(entry.kind) && (entry.kind === "item" || entry.itemId === null)));
  const wanted = parts.length + whole.length > LENS_NUMBER_MAX ? whole : [...parts, ...whole];
  return {
    cropped: wanted.length < parts.length + whole.length || wanted.length > LENS_NUMBER_MAX,
    things: wanted.slice(0, LENS_NUMBER_MAX).map(({ ref, kind, label, itemId, revision, rect }) => {
      const item = kind === "item" && itemId !== null ? itemOf(itemId) : undefined;
      return { ref, kind, label: item?.title ?? label, itemId, revision: item?.revision ?? revision, changedAt: item?.changedAt ?? null, rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } };
    }),
  };
}

/** Whether a number may go on standing for what it was given to. */
export const sameThing = (was: LensThing, now: LensThing): boolean =>
  was.ref === now.ref && was.revision === now.revision && (was.changedAt === null || now.changedAt === null || was.changedAt === now.changedAt);

/** How many areas in view have no structure the page can read. */
export function plainAreas(root: Element): number {
  const area = root.getBoundingClientRect();
  return [...root.querySelectorAll("iframe,canvas,embed,object")].filter((element) => {
    if (element.closest(`[${CANVAS_CHROME}]`) !== null || !isSeen(element)) return false;
    const box = element.getBoundingClientRect();
    return box.width > 24 && box.height > 24 && box.right > area.left && box.left < area.right && box.bottom > area.top && box.top < area.bottom;
  }).length;
}
