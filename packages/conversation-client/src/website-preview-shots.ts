import { ATTACHMENT_LIMITS } from "@clarkcant/contracts";
import { GatewayError, type GatewayClient } from "./api.ts";
import type { AttachmentComposerState } from "./use-attachment-composer.ts";
import type { WebsitePreviewBinding } from "./website-preview-bytes.ts";
import type { WebsiteReviews } from "./website-reviews.ts";

export interface WebsitePreviewActions {
  conversationId: string;
  read: GatewayClient["websitePreview"];
  addFiles: AttachmentComposerState["addFiles"];
  chips: AttachmentComposerState["chips"];
  reviews?: WebsiteReviews;
  retake?: (text: string, list: HTMLElement) => void;
  replying?: boolean;
}

const FILENAMES = {
  single: "website-screenshot.png",
  overview: "website-homepage.png",
  section: "website-guide.png",
};
export type WebsiteShot = { slot: keyof typeof FILENAMES; preview: WebsitePreviewBinding };
/** Only the composer keeps the files alive. Each position can recognize its chip, never retrieve the file. */
export type WebsiteSubmission = readonly WeakSet<Blob>[];

export function validWebsiteSelection(shots: readonly WebsiteShot[]): boolean {
  const [first, second] = shots;
  if (!first || shots.length > 2) return false;
  if (!second) return true;
  return first.slot !== "single" && second.slot !== "single" && first.slot !== second.slot &&
    first.preview.digest !== second.preview.digest && first.preview.expiresAt === second.preview.expiresAt;
}

/** Only the order and selection change. A preview always keeps its original identity. */
export function editWebsiteShots(
  history: readonly WebsiteShot[][], edit: "swap" | "undo" | WebsiteShot["slot"],
): readonly WebsiteShot[][] {
  if (edit === "undo") return history.length > 1 ? history.slice(0, -1) : history;
  const selected = history.at(-1);
  if (selected?.length !== 2) return history;
  const next = edit === "swap" ? selected.toReversed() : selected.filter(({ slot }) => slot !== edit);
  return [...history, next];
}

/** Recheck every selected binding before the composer stores any bytes. Never upload the displayed URL. */
export async function attachWebsiteShots(
  taskId: string, shots: readonly WebsiteShot[], current: () => WebsitePreviewActions, signal: AbortSignal,
  onReadFailure?: (shot: WebsiteShot) => void,
  onSubmit?: (submitted: WebsiteSubmission) => void,
): Promise<File[] | undefined> {
  if (!validWebsiteSelection(shots)) throw new GatewayError(410, "PREVIEW_UNAVAILABLE", "Invalid screenshot selection");
  const owner = () => {
    signal.throwIfAborted();
    const actions = current();
    if (shots.some(({ preview }) => actions.conversationId !== preview.conversationId || Date.parse(preview.expiresAt) <= Date.now())) {
      throw new GatewayError(410, "PREVIEW_UNAVAILABLE", "Screenshot unavailable");
    }
    return actions;
  };
  const files: File[] = [];
  for (const shot of shots) {
    const start = owner();
    if (start.chips.length + shots.length > ATTACHMENT_LIMITS.maxPerMessage) return;
    try {
      const png = await start.read(taskId, shot.preview, signal);
      files.push(new File([png], FILENAMES[shot.slot], { type: "image/png" }));
    } catch (cause) {
      if (!signal.aborted) onReadFailure?.(shot);
      throw cause;
    }
  }
  const composer = owner();
  if (composer.chips.length + shots.length > ATTACHMENT_LIMITS.maxPerMessage) return;
  // A transcript row can unmount while the composer is still storing the batch.
  onSubmit?.(files.map((file) => new WeakSet<Blob>([file])));
  await composer.addFiles(files);
  return files;
}

/** A resolved upload may have been refused or removed. Only the chip for this exact File can confirm it. */
export function websiteAttachmentState(
  chips: WebsitePreviewActions["chips"], file: File | WeakSet<Blob>,
): "attaching" | "draft" | "declined" {
  const chip = chips.find(({ localImage }) => localImage && (file instanceof WeakSet ? file.has(localImage) : localImage === file));
  if (chip?.state === "checking") return "attaching";
  return chip?.state === "ready" && chip.attachmentId ? "draft" : "declined";
}

export function websiteShotReceipt(chips: WebsitePreviewActions["chips"], files: readonly File[] | WebsiteSubmission) {
  const states = files.map((file) => websiteAttachmentState(chips, file));
  if (states.includes("attaching")) return "attaching";
  if (!states.includes("draft")) return "declined";
  return states.includes("declined") ? "partial" : "draft";
}
