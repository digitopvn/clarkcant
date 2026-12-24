import { ATTACHMENT_LIMITS, type DesktopShotRequest, type WebsiteShotEdit } from "@clarkcant/contracts";
import { GatewayError, type GatewayClient } from "./api.ts";
import type { AttachmentComposerState } from "./use-attachment-composer.ts";
import type { WebsitePreviewBinding } from "./website-preview-bytes.ts";
import type { DashboardPair, WebsiteReviews } from "./website-reviews.ts";

export type TakeShot = (taskId: string, request: DesktopShotRequest) => Promise<void>;

export interface WebsitePreviewActions {
  conversationId: string;
  read: GatewayClient["websitePreview"];
  addFiles: AttachmentComposerState["addFiles"];
  chips: AttachmentComposerState["chips"];
  reviews?: WebsiteReviews;
  retake?: (text: string, list: HTMLElement) => void;
  replying?: boolean;
  /** Send one message the person pressed a button for, with the pictures that are on the composer. */
  sendWithFiles?: (text: string) => void;
  /** Hand over the picture of a page only the person can open. */
  takeShot?: TakeShot;
}

const FILENAMES = {
  single: "website-screenshot.png",
  overview: "website-homepage.png",
  section: "website-guide.png",
};
export const PRICING_FILENAME = "website-pricing.png";
export type WebsiteShot = { slot: keyof typeof FILENAMES; preview: WebsitePreviewBinding };
export interface WebsiteSubmission {
  dashboardAfter?: WebsiteShot["slot"];
  /** Only the composer keeps the files alive. Each position can recognize its chip, never retrieve the file. */
  files: readonly WeakSet<Blob>[];
  pending: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

/** A remounted row may still see the chip list from before addFiles dispatched its first update. */
function beginSubmission(files: readonly WeakSet<Blob>[], source?: DashboardPair) {
  let pending = true;
  const listeners = new Set<() => void>();
  const submitted: WebsiteSubmission = {
    files,
    ...(source && { dashboardAfter: source.first.slot }),
    pending: () => pending,
    subscribe(listener) {
      if (pending) listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  function settle() {
    pending = false;
    for (const listener of listeners) listener();
    listeners.clear();
  }
  return { submitted, settle };
}

export function validWebsiteSelection(shots: readonly WebsiteShot[]): boolean {
  const [first, second] = shots;
  if (!first || shots.length > 2) return false;
  if (!second) return true;
  return first.slot !== "single" && second.slot !== "single" && first.slot !== second.slot &&
    first.preview.digest !== second.preview.digest && first.preview.expiresAt === second.preview.expiresAt;
}

/** Only the order and selection change. A preview always keeps its original identity. */
export function editWebsiteShots(
  history: readonly WebsiteShot[][], edit: WebsiteShotEdit,
): readonly WebsiteShot[][] {
  if (edit === "undo") return history.length > 1 ? history.slice(0, -1) : history;
  const selected = history.at(-1);
  if (selected?.length !== 2) return history;
  if (edit === "swap") return [...history, selected.toReversed()];
  if (edit === "omit-first") return [...history, [selected[1]!]];
  if (edit === "omit-second") return [...history, [selected[0]!]];
  return history;
}

/** Recheck every selected binding before the composer stores any bytes. Never upload the displayed URL. */
export async function attachWebsiteShots(
  taskId: string, shots: readonly WebsiteShot[], current: () => WebsitePreviewActions, signal: AbortSignal,
  onReadFailure?: (shot: WebsiteShot) => void,
  onSubmit?: (submitted: WebsiteSubmission) => void,
  source?: DashboardPair,
  sectionName = FILENAMES.section,
): Promise<File[] | undefined> {
  if (!validWebsiteSelection(shots)) throw new GatewayError(410, "PREVIEW_UNAVAILABLE", "Invalid screenshot selection");
  const initial = current();
  const revision = initial.reviews?.composerRevision();
  // This one explicit attachment choice never becomes a public retake target.
  const chosen = source ? [source.first, shots[0]!] : shots;
  const files: File[] = [];
  const owner = (queued = false) => {
    signal.throwIfAborted();
    const actions = current();
    const ownBatch = queued && actions.chips.length === files.length &&
      actions.chips.every(({ localImage }, index) => localImage === files[index]);
    if (source && (shots.length !== 1 || shots[0]!.slot !== "single" ||
      !actions.reviews || actions.reviews !== initial.reviews || actions.reviews.composerRevision() !== revision ||
      (!ownBatch && (actions.chips !== initial.chips || actions.chips.length)) || actions.replying ||
      actions.reviews.forDashboard(taskId, shots[0]!.preview) !== source)) {
      throw new GatewayError(409, "PREVIEW_CHANGED", "Screenshot selection or draft changed");
    }
    if (chosen.some(({ preview }) => actions.conversationId !== preview.conversationId || Date.parse(preview.expiresAt) <= Date.now())) {
      throw new GatewayError(410, "PREVIEW_UNAVAILABLE", "Screenshot unavailable");
    }
    return actions;
  };
  for (const shot of chosen) {
    const start = owner();
    if (start.chips.length + chosen.length > ATTACHMENT_LIMITS.maxPerMessage) return;
    try {
      const png = await start.read(taskId, shot.preview, signal);
      const name = source && shot.slot === "single" ? "dashboard.png" : shot.slot === "section" ? sectionName : FILENAMES[shot.slot];
      files.push(new File([png], name, { type: "image/png" }));
    } catch (cause) {
      if (!signal.aborted) onReadFailure?.(shot);
      throw cause;
    }
  }
  const composer = owner();
  if (composer.chips.length + chosen.length > ATTACHMENT_LIMITS.maxPerMessage) return;
  const batch = onSubmit && beginSubmission(files.map((file) => new WeakSet<Blob>([file])), source);
  if (batch) onSubmit?.(batch.submitted);
  try {
    if (!source) await composer.addFiles(files);
    else await composer.addFiles(files, async (target) => {
      // The public upload can stall. Re-read the exact approved digest from the host before storing the dashboard.
      try {
        const active = owner(true);
        if (target !== active.conversationId) return false;
        await active.read(taskId, shots[0]!.preview, signal);
        return owner(true).conversationId === target;
      } catch {
        return false;
      }
    });
  } finally {
    // The composer settles any submitted chips, even if the row was unmounted.
    batch?.settle();
  }
  return files;
}

/**
 * A resolved upload may have been refused or removed. Only the chip for this exact File can confirm it. One that waits
 * in the browser until the person agrees to the upload is in the draft already: attaching it again would add it twice.
 */
export function websiteAttachmentState(
  chips: WebsitePreviewActions["chips"], file: File | WeakSet<Blob>,
): "attaching" | "draft" | "declined" {
  const chip = chips.find(({ localImage }) => localImage && (file instanceof WeakSet ? file.has(localImage) : localImage === file));
  if (chip?.state === "checking") return "attaching";
  return chip?.state === "local" || (chip?.state === "ready" && chip.attachmentId) ? "draft" : "declined";
}

export function websiteShotReceipt(chips: WebsitePreviewActions["chips"], files: readonly (File | WeakSet<Blob>)[]) {
  const states = files.map((file) => websiteAttachmentState(chips, file));
  if (states.includes("attaching")) return "attaching";
  if (!states.includes("draft")) return "declined";
  return states.includes("declined") ? "partial" : "draft";
}
