import type { AppIntent, DesktopContextRef } from "@clarkcant/contracts";

import { splitRefused, type AttachmentChip } from "../attachments.ts";

/**
 * One thing in the context tray.
 *
 * `attached` is with the message being written: a chip, the one place attachments are kept. `suggested` was brought in
 * from the desktop and is only here: the shell holds it, for a few minutes, and nothing sends it before it is attached.
 */
export type TrayRow =
  | { state: "attached"; key: string; chip: AttachmentChip }
  | { state: "suggested"; key: string; item: DesktopContextRef };

/**
 * What the tray holds, in the order it is drawn and counted: what is attached first, then what is only suggested.
 *
 * A thing that is being attached is listed once, as the copy on its way. One whose copy failed is still suggested, so it
 * can be tried again, and its failed copy is left to the composer, which says why. A crowd of refused files is no row here.
 */
export function trayRows(chips: readonly AttachmentChip[], items: readonly DesktopContextRef[]): TrayRow[] {
  const held = new Set(items.map((item) => item.handle as string));
  const attached = splitRefused(chips).listed.filter((chip) => !(chip.state === "failed" && chip.source?.handle !== undefined && held.has(chip.source.handle)));
  const copied = new Set(attached.flatMap((chip) => (chip.source?.handle === undefined ? [] : [chip.source.handle])));
  return [
    ...attached.map((chip): TrayRow => ({ state: "attached", key: chip.id, chip })),
    ...items.filter((item) => !copied.has(item.handle)).map((item): TrayRow => ({ state: "suggested", key: item.handle, item })),
  ];
}

export function isPicture(row: TrayRow): boolean {
  return row.state === "attached" ? row.chip.mime.startsWith("image/") : row.item.kind === "region" || row.item.mimeType?.startsWith("image/") === true;
}

/**
 * The things the words can mean: none, the one, or two that only the person can tell apart.
 *
 * The number drawn on a thing is what it is called by. "Ảnh 2" is the thing with the 2, unless that is no picture and there
 * is a second picture too. "Ảnh thứ hai" is the second of the pictures, unless the thing with the 2 is another picture. With
 * no place named, one thing is meant only when there is only one it could be.
 */
export function rowsMeant(rows: readonly TrayRow[], { trayPosition, trayThing, trayNumbered }: Pick<AppIntent, "trayPosition" | "trayThing" | "trayNumbered">): readonly TrayRow[] {
  const pictures = trayThing === "picture" ? rows.filter(isPicture) : rows;
  if (trayPosition === undefined) return pictures.length === 1 ? pictures : [];
  const counted = trayPosition === -1 ? pictures.at(-1) : pictures[trayPosition - 1];
  const drawn = trayThing === "picture" && trayPosition !== -1 ? rows[trayPosition - 1] : counted;
  const picture = drawn !== undefined && (trayThing !== "picture" || isPicture(drawn));
  const meant = trayNumbered === true ? [drawn, picture ? undefined : counted] : [picture ? drawn : undefined, counted];
  return [...new Set(meant.filter((row) => row !== undefined))];
}

/**
 * The same for several places at once, and every one of them has to be there: `undefined` when one is not, and
 * `"unclear"` when the numbers drawn on the things and their order among the pictures come to different things.
 */
export function severalMeant(
  rows: readonly TrayRow[],
  { trayPositions = [], trayThing, trayNumbered }: Pick<AppIntent, "trayPositions" | "trayThing" | "trayNumbered">,
): readonly TrayRow[] | "unclear" | undefined {
  const at = (among: readonly TrayRow[]): readonly TrayRow[] | undefined => {
    const found = trayPositions.map((place) => among.at(place < 0 ? place : place - 1));
    return found.every((row) => row !== undefined) ? [...new Set(found)] : undefined;
  };
  const counted = at(trayThing === "picture" ? rows.filter(isPicture) : rows);
  // "The last two pictures" are counted, as no number is drawn from the end.
  const drawn = trayThing === "picture" && trayPositions.every((place) => place > 0) ? at(rows) : counted;
  const pictures = drawn !== undefined && (trayThing !== "picture" || drawn.every(isPicture));
  if (counted === undefined || drawn === undefined) {
    if (trayNumbered !== true) return pictures ? (drawn ?? counted) : counted;
    // As for one: a number on something that is no picture, where there is a picture of that number too, could be either.
    const among = rows.filter(isPicture);
    const either = !pictures && drawn !== undefined && trayPositions.some((place) => among[place - 1] !== undefined && !isPicture(rows[place - 1] as TrayRow));
    return either ? "unclear" : (drawn ?? counted);
  }
  if (counted.length === drawn.length && counted.every((row) => drawn.includes(row))) return counted;
  // By number, pictures alone are what the numbers say. By order, no thing that is no picture is meant.
  if (trayNumbered === true) return pictures ? drawn : "unclear";
  return pictures ? "unclear" : counted;
}

/** The applications the things came from, each once, in the order they are drawn. */
export function sourceApps(rows: readonly TrayRow[]): string[] {
  return [...new Set(rows.flatMap((row) => {
    const app = row.state === "attached" ? row.chip.source?.app : row.item.source.app;
    return app === undefined || app.trim() === "" ? [] : [app];
  }))];
}

/** The tray as it was drawn from a moment on (`performance.now()`). */
export interface DrawnTray {
  at: number;
  rows: readonly TrayRow[];
}

/** Longer than a sentence takes to say and to be answered. */
const DRAWN_MS = 20_000;

/** What the thing is, whether it still waits or is on its way with the message. */
const thingOf = (row: TrayRow): string => (row.state === "suggested" ? row.item.handle : (row.chip.source?.handle ?? row.chip.id));

export function rememberTray(drawn: readonly DrawnTray[], now: DrawnTray): DrawnTray[] {
  const kept = drawn.filter((_, index) => now.at - (drawn[index + 1]?.at ?? now.at) <= DRAWN_MS);
  const same = kept.at(-1)?.rows.map(thingOf).join(" ") === now.rows.map(thingOf).join(" ");
  return same ? kept : [...kept, now];
}

/**
 * The things a sentence is about, in the order they had when it began.
 *
 * "The second one" is the second one the person was looking at. A thing brought in while they spoke is not among these,
 * and one that is gone by now is `undefined` in its place, so nothing moves up to be taken for it. For a sentence from
 * before anything that is remembered there is no answer: a later list would give its places to other things.
 */
export function rowsWhenSaid(drawn: readonly DrawnTray[], now: readonly TrayRow[], at: number | undefined): readonly { then: TrayRow; now: TrayRow | undefined }[] | undefined {
  const then = at === undefined ? now : drawn.findLast((one) => one.at <= at)?.rows;
  return then?.map((row) => ({ then: row, now: now.find((one) => thingOf(one) === thingOf(row)) }));
}
