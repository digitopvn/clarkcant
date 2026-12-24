import { chooseCaptures, TURN_SCENE_LIMITS, type TurnCaptureRefusal } from "@clarkcant/contracts";

import type { DesktopContextClient } from "../desktop-context.ts";
import type { TurnCaptures } from "./turn-screen.ts";

/**
 * "Mấy ảnh vừa chụp": the newest pictures in the one folder the person allowed, stored as files of the conversation.
 *
 * Without a number it is what was taken in the last quarter of an hour, since "just now" is not last week. With one it is
 * that many and may reach back for them, but never past a day: an older picture is not one that was just taken, and
 * nobody asked for it to be sent anywhere. Clark never learns where the folder is, and with the permission off nothing is looked at.
 *
 * "Mấy ảnh trang giá vừa chụp" are the ones whose own name, or the title of the window they are of, says so. Being new
 * does not make a picture one of them: when the names leave it open, what may be meant comes back as `unsure` for the
 * person to choose from, kept as files of the conversation and given to nobody.
 */
const JUST_NOW_MS = 15 * 60_000;
/** As far back as the desktop looks by age. */
const LATELY_MS = 24 * 60 * 60_000;
/** As many as the desktop names at once. */
const NAMED_MAX = 12;

type Store = (file: File) => Promise<string>;

const refused = (why: TurnCaptureRefusal): TurnCaptures => ({ attachmentIds: [], refused: why });

export async function newCaptures(desktop: Pick<DesktopContextClient, "recentScreenshots" | "attach" | "release"> | undefined, count: number | null, store: Store, about?: string): Promise<TurnCaptures> {
  if (desktop === undefined) return refused("unsupported");
  const answer = await desktop.recentScreenshots(about === undefined ? (count ?? TURN_SCENE_LIMITS.captures) : NAMED_MAX, count === null ? JUST_NOW_MS : LATELY_MS);
  if (!answer.ok) {
    if (answer.refused === "NO_FOLDER" || answer.refused === "GRANT_MISSING") return refused("off");
    if (answer.refused === "NOTHING_SELECTED") return refused("none");
    return refused(answer.refused === "UNSUPPORTED" ? "unsupported" : "failed");
  }
  const { items, incomplete } = answer.collection;
  const attachmentIds: string[] = [];
  let sure = true;
  try {
    // The folder holds more than one look covers, so which are the newest is not known.
    if (incomplete) return refused("failed");
    let wanted = items;
    if (about !== undefined) {
      const chosen = chooseCaptures(about, count, items.map(({ label, source, region }) => ({ name: label, window: source.windowTitle ?? region?.window?.title })));
      // "All the ones of that" is not known when there may be more than were named, or more than a message carries.
      sure = chosen.sure && (count !== null || (items.length < NAMED_MAX && chosen.at.length <= TURN_SCENE_LIMITS.captures));
      wanted = chosen.at.flatMap((at) => items[at] ?? []).slice(0, TURN_SCENE_LIMITS.captures);
    }
    for (const { handle } of wanted) {
      const file = await desktop.attach(handle);
      if (!file.ok) return refused(file.refused === "GRANT_MISSING" ? "off" : "failed");
      attachmentIds.push(await store(file.file));
    }
  } catch {
    // Some of the pictures asked for are not the pictures asked for.
    return refused("failed");
  } finally {
    for (const { handle } of items) void desktop.release(handle);
  }
  return attachmentIds.length === 0 ? refused("none") : { attachmentIds, refused: sure ? null : "unsure" };
}
