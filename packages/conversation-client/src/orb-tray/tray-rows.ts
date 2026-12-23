import type { DesktopContextRef, TrayPosition, TrayThing } from "@clarkcant/contracts";

import type { AttachmentChip } from "../attachments.ts";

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
 * can be tried again, and its failed copy is left to the composer, which says why.
 */
export function trayRows(chips: readonly AttachmentChip[], items: readonly DesktopContextRef[]): TrayRow[] {
  const held = new Set(items.map((item) => item.handle as string));
  const attached = chips.filter((chip) => !(chip.state === "failed" && chip.source?.handle !== undefined && held.has(chip.source.handle)));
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
 * The thing a person means by "ảnh thứ hai", or `undefined` when there is none there.
 *
 * A picture is counted among the pictures alone, as people count them. With no place named, one thing is meant only when
 * there is only one it could be.
 */
export function rowMeant(
  rows: readonly TrayRow[],
  { trayPosition, trayThing }: { trayPosition?: TrayPosition | undefined; trayThing?: TrayThing | undefined },
): TrayRow | undefined {
  const counted = trayThing === "picture" ? rows.filter(isPicture) : rows;
  if (trayPosition === undefined) return counted.length === 1 ? counted[0] : undefined;
  return trayPosition === -1 ? counted.at(-1) : counted[trayPosition - 1];
}

/** The applications the things came from, each once, in the order they are drawn. */
export function sourceApps(rows: readonly TrayRow[]): string[] {
  return [...new Set(rows.flatMap((row) => {
    const app = row.state === "attached" ? row.chip.source?.app : row.item.source.app;
    return app === undefined || app.trim() === "" ? [] : [app];
  }))];
}
