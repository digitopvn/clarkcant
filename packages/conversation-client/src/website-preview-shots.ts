import { ATTACHMENT_LIMITS, type DesktopShotRequest, type WebsiteEditOutcome, type WebsiteShotEdit, type WebsiteShotRef } from "@clarkcant/contracts";
import { GatewayError, type GatewayClient } from "./api.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import type { MessageKey } from "./i18n/messages.ts";
import type { AttachmentComposerState } from "./use-attachment-composer.ts";
import type { WebsitePreviewBinding } from "./website-preview-bytes.ts";
import type { WebsiteReviews } from "./website-reviews.ts";

/** Hands a picture of the person's screen to the node, which answers with the picture it kept. */
export type TakeShot = (taskId: string, request: DesktopShotRequest) => Promise<WebsitePreviewBinding | void>;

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
  overview: "website-homepage.png",
  section: "website-guide.png",
  dashboard: "dashboard.png",
};
export const PRICING_FILENAME = "website-pricing.png";
export type ShotSlot = keyof typeof FILENAMES;
export interface WebsiteShot {
  slot: ShotSlot;
  preview: WebsitePreviewBinding;
  /** The task that keeps the picture, when it is not the one of the card that shows it. */
  taskId?: string;
  /** The person's own picture, which is in this page alone until it is attached. */
  file?: File;
}
/** The chosen pictures after each change, first the whole set. One that has no picture yet keeps its place. */
export type ShotHistory = readonly (readonly ShotSlot[])[];

export interface WebsiteSubmission {
  /** Only the composer keeps the files alive. Each position can recognize its chip, never retrieve the file. */
  files: readonly WeakSet<Blob>[];
  pending: () => boolean;
  subscribe: (listener: () => void) => () => void;
}

/** A remounted row may still see the chip list from before addFiles dispatched its first update. */
function beginSubmission(files: readonly WeakSet<Blob>[]) {
  let pending = true;
  const listeners = new Set<() => void>();
  const submitted: WebsiteSubmission = {
    files,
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
  return shots.length > 0 && new Set(shots.map(({ slot }) => slot)).size === shots.length &&
    new Set(shots.map(({ preview }) => preview.digest)).size === shots.length &&
    shots.every(({ preview }) => preview.expiresAt === shots[0]!.preview.expiresAt);
}

/**
 * Only the order and the selection change, never a picture. The numbers are the ones on screen, so a picture that is
 * still waited for has none; it keeps its place among the others all the same. The second public page answers to
 * “guide” or to “pricing”, whichever it is.
 */
export function editWebsiteShots(
  history: ShotHistory, edit: WebsiteShotEdit, shown: (slot: ShotSlot) => boolean = () => true, pricing = false,
): { outcome: WebsiteEditOutcome; history: ShotHistory; focus?: ShotSlot } {
  const all = history.at(-1)!;
  const selected = all.filter(shown);
  const unchanged = (outcome: WebsiteEditOutcome) => ({ outcome, history });
  if (edit === "undo") {
    for (let length = history.length - 1; length > 0; length--) {
      // A change to a picture that is gone since then would undo nothing the person can see.
      if (history[length - 1]!.filter(shown).join() !== selected.join()) return { outcome: "applied", history: history.slice(0, length) };
    }
    return unchanged("nothing");
  }
  const slotOf = (name: Extract<WebsiteShotRef, string>): ShotSlot | undefined =>
    name === "home" ? "overview" : name === "dashboard" ? "dashboard" : (name === "pricing") === pricing ? "section" : undefined;
  if ("restore" in edit) {
    const whole = history[0]!.filter(shown);
    const out = whole.filter((slot) => !all.includes(slot));
    // A picture that was left out has no number on screen. The only one left out needs none.
    const slot = typeof edit.restore === "string" ? slotOf(edit.restore) : out.length === 1 ? out[0] : whole[edit.restore - 1];
    if (typeof edit.restore === "number" && !out.length) return unchanged("nothing");
    if (slot && selected.includes(slot)) return unchanged(typeof edit.restore === "string" ? "present" : "missing");
    if (!slot || !out.includes(slot)) return unchanged("missing");
    return { outcome: "applied", history: includeWebsiteShot(history, slot), focus: slot };
  }
  const at = (ref: WebsiteShotRef) => typeof ref === "number" ? selected[ref - 1] : selected.find((slot) => slot === slotOf(ref));
  const [one, two] = ("omit" in edit ? [edit.omit] : edit.swap).map(at);
  if (!one || (!two && "swap" in edit)) return unchanged("missing");
  if (!two) {
    return selected.length === 1 ? unchanged("last")
      : { outcome: "applied", history: [...history, all.filter((slot) => slot !== one)] };
  }
  if (one === two) return unchanged("missing");
  // The keyboard stays on the picture that moved earlier.
  const focus = selected.indexOf(one) > selected.indexOf(two) ? two : one;
  return { outcome: "applied", history: [...history, all.map((slot) => slot === one ? two : slot === two ? one : slot)], focus };
}

/** What came of a change the person typed, in one sentence. */
export function websiteEditSaid(
  t: (key: MessageKey) => string, edit: WebsiteShotEdit | "clarify", outcome: WebsiteEditOutcome, count = 0,
): string {
  if (edit === "clarify") return t("blocks.website.editUnclear");
  if (outcome === "unavailable") return t("blocks.website.editUnavailable");
  if (outcome === "last") return t("blocks.website.editLast");
  if (outcome === "present") return t("blocks.website.editPresent");
  if (outcome === "nothing") return t(edit !== "undo" && "restore" in edit ? "blocks.website.editNoneOut" : "blocks.website.editNothing");
  if (edit === "undo") return t("blocks.website.restored");
  const refs = "omit" in edit ? [edit.omit] : "restore" in edit ? [edit.restore] : edit.swap;
  const name = (ref: WebsiteShotRef) => typeof ref === "number" ? String(ref) : t(PAGE_KEYS[ref]).toLocaleLowerCase();
  if (outcome === "missing") {
    if ("restore" in edit) return t("blocks.website.editRestoreUnclear");
    const page = refs.find((ref) => typeof ref === "string");
    if (page !== undefined) return fillMessage(t("blocks.website.editMissingPage"), { name: name(page) });
    const numbers = refs.filter((ref) => typeof ref === "number");
    return fillMessage(t(count === 1 ? "blocks.website.editMissingOne" : "blocks.website.editMissing"),
      { index: numbers.find((one) => one > count) ?? numbers[0] ?? 0, count });
  }
  if ("restore" in edit) return t("blocks.website.broughtBack");
  if ("omit" in edit) {
    return typeof edit.omit === "number" ? fillMessage(t("blocks.website.omitted"), { index: edit.omit })
      : fillMessage(t("blocks.website.omittedPage"), { name: name(edit.omit) });
  }
  return edit.swap.every((ref) => typeof ref === "number")
    ? fillMessage(t("blocks.website.swapped"), { first: edit.swap[0] as number, second: edit.swap[1] as number })
    : t("blocks.website.reordered");
}

const PAGE_KEYS = {
  home: "blocks.website.overview", guide: "blocks.website.section", pricing: "blocks.website.pricing", dashboard: "blocks.website.dashboard",
} as const satisfies Record<string, MessageKey>;

/** Bring back a picture the person left out and now adds again, where it was asked for. */
export function includeWebsiteShot(history: ShotHistory, slot: ShotSlot): ShotHistory {
  const all = history.at(-1)!;
  if (all.includes(slot)) return history;
  // Before the first one that was asked for after it, so two that come back keep their order.
  const rank = history[0]!.indexOf(slot);
  const next = all.findIndex((other) => history[0]!.indexOf(other) > rank);
  return [...history, all.toSpliced(next < 0 ? all.length : next, 0, slot)];
}

/** Recheck every selected binding before the composer stores any bytes. Never upload the displayed URL. */
export async function attachWebsiteShots(
  taskId: string, shots: readonly WebsiteShot[], current: () => WebsitePreviewActions, signal: AbortSignal,
  onReadFailure?: (shot: WebsiteShot) => void,
  onSubmit?: (submitted: WebsiteSubmission) => void,
  sectionName = FILENAMES.section,
): Promise<File[] | undefined> {
  if (!validWebsiteSelection(shots)) throw new GatewayError(410, "PREVIEW_UNAVAILABLE", "Invalid screenshot selection");
  const files: File[] = [];
  const owner = () => {
    signal.throwIfAborted();
    const actions = current();
    if (shots.some(({ preview }) => actions.conversationId !== preview.conversationId || Date.parse(preview.expiresAt) <= Date.now())) {
      throw new GatewayError(410, "PREVIEW_UNAVAILABLE", "Screenshot unavailable");
    }
    return actions;
  };
  const read = (actions: WebsitePreviewActions, shot: WebsiteShot) =>
    shot.file ? Promise.resolve(shot.file) : actions.read(shot.taskId ?? taskId, shot.preview, signal);
  for (const shot of shots) {
    const start = owner();
    if (start.chips.length + shots.length > ATTACHMENT_LIMITS.maxPerMessage) return;
    try {
      const png = await read(start, shot);
      files.push(new File([png], shot.slot === "section" ? sectionName : FILENAMES[shot.slot], { type: "image/png" }));
    } catch (cause) {
      if (!signal.aborted) onReadFailure?.(shot);
      throw cause;
    }
  }
  const composer = owner();
  if (composer.chips.length + shots.length > ATTACHMENT_LIMITS.maxPerMessage) return;
  const batch = onSubmit && beginSubmission(files.map((file) => new WeakSet<Blob>([file])));
  if (batch) onSubmit?.(batch.submitted);
  // A private picture the node holds. An earlier upload can stall, so ask again whether it may still be used right
  // before it is stored. The composer asks that of the last file it is given, so the ones after it follow on their own.
  const released = shots.findIndex(({ slot, file }) => slot === "dashboard" && !file);
  try {
    const [kept] = released < 0 ? [] : (await composer.addFiles(files.slice(0, released + 1), async (target) => {
      try {
        await read(owner(), shots[released]!);
        return owner().conversationId === target;
      } catch {
        return false;
      }
    })).slice(-1);
    const rest = files.slice(released + 1);
    if (rest.length && (released < 0 || kept?.state === "added")) await (released < 0 ? composer : owner()).addFiles(rest);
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
