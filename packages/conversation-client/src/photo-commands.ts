import { attachmentRefSchema, type AttachmentRef, type PhotoEdits } from "@clarkcant/contracts";

import type { TimelineMessage } from "./api.ts";

import type { PhotoOutcome } from "./photo-edits.ts";

/** Carries out one request about a photo, or `undefined` when there is no photo here it could be about. */
export type PhotoExecutor = (edits: PhotoEdits) => PhotoOutcome | undefined | Promise<PhotoOutcome | undefined>;

const executors: PhotoExecutor[] = [];

/** Offer to carry out photo edits asked for through Clark, until the returned function is called. */
export function offerPhotoEdits(run: PhotoExecutor): () => void {
  executors.push(run);
  return () => {
    const at = executors.lastIndexOf(run);
    if (at >= 0) executors.splice(at, 1);
  };
}

/** The photo that was opened last answers first; a composer whose photo could still be opened answers after it. */
export async function runPhotoEdits(edits: PhotoEdits): Promise<PhotoOutcome | undefined> {
  for (const run of [...executors].reverse()) {
    const outcome = await run(edits);
    if (outcome) return outcome;
  }
  return undefined;
}

/**
 * The photos "this photo" can mean once a message took them along: those of the newest message the person sent with files.
 * A message with something else in it than photos is still about its photos here, because only a photo can be edited.
 */
export function lastSentPhotos(messages: readonly Pick<TimelineMessage, "role" | "blocks">[]): AttachmentRef[] {
  for (const { role, blocks } of [...messages].reverse()) {
    if (role !== "user") continue;
    const files = blocks.flatMap((block) => block["type"] === "attachment" ? attachmentRefSchema.safeParse(block["attachment"]).data ?? [] : []);
    if (files.length > 0) return files.filter(({ kind }) => kind === "image");
  }
  return [];
}
