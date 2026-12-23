import { TURN_SCENE_LIMITS, type TurnCaptureRefusal } from "@clarkcant/contracts";

import type { DesktopContextClient } from "../desktop-context.ts";
import type { TurnCaptures } from "./turn-screen.ts";

/**
 * "Mấy ảnh vừa chụp": the newest pictures in the one folder the person allowed, stored as files of the conversation.
 *
 * Without a number it is what was taken in the last quarter of an hour, since "just now" is not last week. With one it is
 * that many and may reach back for them, but never past a day: an older picture is not one that was just taken, and
 * nobody asked for it to be sent anywhere. Clark never learns where the folder is, and with the permission off nothing is looked at.
 */
const JUST_NOW_MS = 15 * 60_000;
/** As far back as the desktop looks by age. */
const LATELY_MS = 24 * 60 * 60_000;

type Store = (file: File) => Promise<string>;

const refused = (why: TurnCaptureRefusal): TurnCaptures => ({ attachmentIds: [], refused: why });

export async function newCaptures(desktop: Pick<DesktopContextClient, "recentScreenshots" | "attach" | "release"> | undefined, count: number | null, store: Store): Promise<TurnCaptures> {
  if (desktop === undefined) return refused("unsupported");
  const answer = await desktop.recentScreenshots(count ?? TURN_SCENE_LIMITS.captures, count === null ? JUST_NOW_MS : LATELY_MS);
  if (!answer.ok) {
    if (answer.refused === "NO_FOLDER" || answer.refused === "GRANT_MISSING") return refused("off");
    if (answer.refused === "NOTHING_SELECTED") return refused("none");
    return refused(answer.refused === "UNSUPPORTED" ? "unsupported" : "failed");
  }
  const { items, incomplete } = answer.collection;
  const attachmentIds: string[] = [];
  try {
    // The folder holds more than one look covers, so which are the newest is not known.
    if (incomplete) return refused("failed");
    for (const { handle } of items) {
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
  return attachmentIds.length === 0 ? refused("none") : { attachmentIds, refused: null };
}
