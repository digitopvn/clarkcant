import { typedPhotoEditIntent } from "@clarkcant/contracts";

import type { AttachmentChip } from "./attachments.ts";
import { canEditPhoto, opensAsPhoto, type PhotoCommand } from "./LocalPhotoEditor.tsx";

/** The draft as one photo command, when that is all it says. The same grammar reads it as reads a spoken one. */
export function typedPhotoCommand(draft: string): PhotoCommand | undefined {
  const intent = typedPhotoEditIntent(draft);
  return intent && { intent, text: draft.trim() };
}

/** A picture that will be editable once the node has it: held in a browser, or still on its way. */
export function onItsWay(chip: AttachmentChip): boolean {
  return (chip.state === "local" || chip.state === "checking") && opensAsPhoto(chip.mime) && chip.localImage !== undefined;
}

/**
 * What sending a photo command does with the files beside it: open the one photo, ask which one, or `undefined` when it
 * is a message for Clark after all. Beside a file that is not a picture, the message is about that file as well.
 */
export function photoCommandTarget(chips: readonly AttachmentChip[]): "open" | "choose" | undefined {
  const files = chips.filter(({ state }) => state !== "failed");
  if (files.some(({ mime }) => !mime.startsWith("image/"))) return undefined;
  if (!files.some((chip) => canEditPhoto(chip) || onItsWay(chip))) return undefined;
  return chips.length === 1 && canEditPhoto(files[0]!) ? "open" : "choose";
}
