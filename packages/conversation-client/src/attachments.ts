import { validateAttachmentCandidate } from "@clarkcant/contracts";

import type { SendMessageResult } from "./api.ts";

/**
 * The composer's attachment logic, with no DOM in it.
 *
 * Split out for one reason: the rules a person meets when they add a file — the ceiling, the allowlist, the
 * name check — are the same rules the node applies, and a component cannot be tested against them without a
 * browser. Everything here is a pure function over plain values, so the interesting cases are unit tests
 * rather than screenshots.
 *
 * The one thing this file deliberately does **not** decide is the quota. `clientAccepts` reports on the file
 * in front of it, and the quota depends on everything the principal already stores, which only the node
 * knows. A client that guessed would refuse files the node would have taken.
 */

/** How a thing came to be with the message, which the tray says beside it. Never a path: an application's name at most. */
export interface ChipSource {
  way: "camera" | "crop" | "desktop" | "drop" | "paste" | "picker";
  /** The application it was selected in, as the desktop shell named it. */
  app?: string | undefined;
  /** The name of the file it was cut out of. */
  of?: string | undefined;
  /** The desktop shell's handle for the thing this is a copy of, so the tray does not list the same thing twice. */
  handle?: string | undefined;
}

/** What the interface knows about a file that is on its way to the node. */
export interface AttachmentChip {
  /** Stable for the life of the chip, so removing it does not depend on its name or its index. */
  id: string;
  filename: string;
  mime: string;
  sizeBytes: number;
  /** Only the local image the person picked, dropped or pasted. Never part of a message or voice selection. */
  localImage?: Blob | undefined;
  /** The first lines of a text file that is still only here, read by the page for the person to recognise it by. */
  localText?: string | undefined;
  /**
   * `ready` means the node stored it and its id is usable in a message.
   *
   * `local` is a file in a browser signed in to a node on another computer: picked, and nothing of it sent. The person
   * sees where it would go first. `again` is a file a reopened page remembers by name only: its bytes were in the page
   * that is gone, and no node can read them from the person's device.
   *
   * A failed chip is kept rather than dropped: a person whose file was refused needs to see why, and
   * silently removing it would look like the click did nothing.
   */
  state: "local" | "again" | "checking" | "ready" | "failed";
  /** Present once the node has stored the bytes. */
  attachmentId?: string;
  /** Present when the node or the pre-check refused, phrased for the person reading it. */
  reason?: string | undefined;
  source?: ChipSource | undefined;
  /** Stays for the messages after this one too, until the person takes the pin or the file off. */
  pinned?: boolean | undefined;
}

export type AttachmentAction =
  | { type: "add"; chips: readonly AttachmentChip[] }
  | { type: "move"; id: string; by: -1 | 1 }
  | { type: "remove"; id: string }
  | { type: "peeked"; id: string; text: string }
  /** The upload never reached the node, so the file is still only here. `reason` says so, and it can be tried again. */
  | { type: "held"; id: string; reason: string }
  | { type: "uploading"; ids: readonly string[] }
  | { type: "stored"; id: string; attachmentId: string }
  | { type: "again"; id: string }
  | { type: "pin"; ids: readonly string[]; pinned: boolean }
  /** The person picked the file a reopened page asked for: the new chip takes the old one's place in the order. */
  | { type: "replaced"; id: string; chip: AttachmentChip }
  | { type: "failed"; id: string; reason: string }
  | { type: "sent"; chipIds: readonly string[]; attachmentIds?: readonly string[] }
  | { type: "cleared" };

/** As many refused files as are worth a row each. */
const REFUSED_ROWS = 3;

/**
 * The files drawn one by one, and the refused ones that are said together. A few keep their row, where each says why. A
 * crowd of them would bury the files that did come, so it is counted by reason instead and is no part of the list.
 */
export function splitRefused(chips: readonly AttachmentChip[]): { listed: readonly AttachmentChip[]; refused: readonly AttachmentChip[] } {
  const refused = chips.filter((chip) => chip.state === "failed");
  return refused.length > REFUSED_ROWS ? { listed: chips.filter((chip) => chip.state !== "failed"), refused } : { listed: chips, refused: [] };
}

/**
 * The chip list, as a reducer.
 *
 * A reducer rather than state spread across handlers because the transitions have to hold together: an
 * upload that finishes after its chip was removed must not resurrect it, and `sent` must clear only the
 * chips the message actually carried.
 */
export function attachmentReducer(
  state: readonly AttachmentChip[],
  action: AttachmentAction,
): readonly AttachmentChip[] {
  switch (action.type) {
    case "add":
      return [...state, ...action.chips];
    case "move": {
      // Past its neighbour in the list the person sees, whatever stands between them that is not in it.
      const { listed } = splitRefused(state);
      const from = listed.findIndex((chip) => chip.id === action.id);
      const chip = listed[from];
      const neighbour = listed[from + action.by];
      if (chip === undefined || neighbour === undefined) return state;
      const moved = [...state];
      moved.splice(state.indexOf(chip), 1);
      moved.splice(state.indexOf(neighbour), 0, chip);
      return moved;
    }
    case "remove":
      return state.filter((chip) => chip.id !== action.id);
    case "peeked":
      return state.map((chip) => (chip.id === action.id ? { ...chip, localText: action.text } : chip));
    case "uploading":
      return state.map((chip) =>
        chip.state === "local" && action.ids.includes(chip.id) ? { ...chip, state: "checking" as const, reason: undefined } : chip,
      );
    case "held":
      return state.map((chip) => (chip.id === action.id ? { ...chip, state: "local" as const, reason: action.reason } : chip));
    case "again":
      return state.map((chip) =>
        chip.id === action.id ? { id: chip.id, filename: chip.filename, mime: chip.mime, sizeBytes: chip.sizeBytes, pinned: chip.pinned, state: "again" as const } : chip,
      );
    case "replaced":
      return state.map((chip) => (chip.id === action.id ? action.chip : chip));
    case "pin":
      return state.map((chip) => (action.ids.includes(chip.id) ? { ...chip, pinned: action.pinned } : chip));
    case "stored":
      return state.map((chip) =>
        chip.id === action.id ? { ...chip, state: "ready" as const, attachmentId: action.attachmentId } : chip,
      );
    case "failed":
      return state.map((chip) =>
        chip.id === action.id ? { ...chip, state: "failed" as const, reason: action.reason, localImage: undefined } : chip,
      );
    case "sent": {
      // The chips the message carried are gone because the message now owns them, matched by each chip's own key rather
      // than its attachment id: the same stored file attached again while the reply was written shares the id but is a
      // separate chip, and it belongs to the next message. Everything else stays too, and a failed chip was never sent,
      // so its explanation is the only place the person can read what went wrong.
      // A pinned one stays because the person said so: the next message carries it too.
      const carried = new Set(action.chipIds);
      // A spoken turn can carry a subset of the original tray. Intersect the receipt with those original chips,
      // including all copies of a picked file, never another copy added after the microphone opened.
      const used = action.attachmentIds;
      return state.filter((chip) => !carried.has(chip.id) || chip.pinned === true ||
        (used !== undefined && (chip.attachmentId === undefined || !used.includes(chip.attachmentId))));
    }
    case "cleared":
      // The conversation they were attached for is gone from the screen, so none of them belongs to the next one.
      return [];
    default: {
      // Unreachable while the union is exhaustive. Present because a new action added without a case here
      // must fail loudly rather than leave the chip list in a state nobody decided.
      action satisfies never;
      throw new Error(`unhandled attachment action: ${JSON.stringify(action)}`);
    }
  }
}

/** The files that are still only in this browser: what an upload would send, and how much of it. */
export function heldFiles(chips: readonly AttachmentChip[]): { ids: string[]; sizeBytes: number } {
  const held = chips.filter((chip) => chip.state === "local");
  return { ids: held.map((chip) => chip.id), sizeBytes: held.reduce((sum, chip) => sum + chip.sizeBytes, 0) };
}

/**
 * Whether a file on the composer is by itself something to send. One kept for every message is not: it stays after each
 * send, so an Enter on an empty composer would send it again and again. One still uploading, refused or waiting to be
 * picked again cannot go yet.
 */
export function carriesMessage(chips: readonly AttachmentChip[]): boolean {
  return chips.some((chip) => (chip.state === "ready" || chip.state === "local") && chip.pinned !== true);
}

/** The ids a message should carry: the stored ones, in the order the person chose. */
export function readyAttachmentIds(chips: readonly AttachmentChip[]): string[] {
  return readyChips(chips).map((chip) => chip.attachmentId);
}

/** The chips a message carries, by their own keys: the ones `readyAttachmentIds` takes the ids from. */
export function readyChipIds(chips: readonly AttachmentChip[]): string[] {
  return readyChips(chips).map((chip) => chip.id);
}

export interface VoiceAttachments {
  attachmentIds: string[];
  filenames: string[];
  chipIds: string[];
  pickWhileSpeaking?: boolean;
  /** Local still previews owned by the mounted composer. Never forwarded to the voice session. */
  previews?: ReadonlyMap<string, string>;
}

/** Snapshot all candidates before opening voice. Reattaching a stored artifact can add two chips for it. */
export function voiceAttachments(chips: readonly AttachmentChip[]): VoiceAttachments | undefined {
  const ready = readyChips(chips);
  if (ready.length === 0 || ready.length !== chips.length) return undefined;
  const files = new Map(ready.map((chip) => [chip.attachmentId, chip.filename]));
  return { attachmentIds: [...files.keys()], filenames: [...files.values()], chipIds: ready.map((chip) => chip.id) };
}

function readyChips(chips: readonly AttachmentChip[]): (AttachmentChip & { attachmentId: string })[] {
  return chips.filter(
    (chip): chip is AttachmentChip & { attachmentId: string } => chip.state === "ready" && chip.attachmentId !== undefined,
  );
}

/**
 * What a send the node accepted does to the file chips.
 *
 * `sent`: the message was stored and carries them, so they are its now. `kept`: the host answered a command, which
 * carries no files (`resolution: "app-intent"`), so they stay in the composer for the next message instead of
 * vanishing without a word. A command that then leaves the conversation drops them where every departure does, in
 * `restartSession`; one that does not run (a declined delete, a Stop with nothing to stop) leaves them where they were.
 */
export function chipsAfterAnswer(answer: Pick<SendMessageResult, "resolution">): "sent" | "kept" {
  return answer.resolution === "app-intent" ? "kept" : "sent";
}

/**
 * Whether a file is worth uploading at all.
 *
 * Runs the contract's own rules, so the composer refuses in a millisecond what the node would refuse after
 * a 25 MB upload. `usedBytes` is zero because the quota is the node's to decide.
 */
export function clientAccepts(input: {
  filename: string;
  mime: string;
  sizeBytes: number;
}): { ok: true } | { ok: false; code: string; message: string } {
  const outcome = validateAttachmentCandidate({ ...input, usedBytes: 0 });
  if (outcome.ok) return { ok: true };
  const picture = outcome.code === "ATTACHMENT_TYPE_UNSUPPORTED" && (input.mime.startsWith("image/") || OTHER_PICTURES.test(input.filename));
  return { ok: false, code: picture ? PICTURE_TYPE_UNSUPPORTED : outcome.code, message: outcome.message };
}

/** A picture in a format nothing here reads, which its owner can save as one that is. */
export const PICTURE_TYPE_UNSUPPORTED = "PICTURE_TYPE_UNSUPPORTED";
/** Pictures by name: a computer that does not know the format picks the file without a type. */
const OTHER_PICTURES = /\.(?:heic|heif|avif|tiff?|bmp|svg|jxl|dng|cr2|cr3|nef|arw)$/iu;

/**
 * A size a person can read.
 *
 * One decimal below ten, none above it: `1.5 KB` and `12 KB` are both answers somebody can compare at a
 * glance, whereas `1.5000 KB` is a number pretending to be precise about a file size.
 */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${rounded} ${units[unit]}`;
}

/**
 * The extension a pasted file should carry for a content type.
 *
 * A naming table, not an allowlist: which types a node accepts is decided by the contract, and this only
 * says what to call a nameless file of one of them. The two types whose subtype is not their extension
 * (`image/jpeg`, `text/plain`) are why it is a table rather than a split on the slash.
 */
const PASTED_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "text/tab-separated-values": "tsv",
  "application/json": "json",
  "audio/wav": "wav",
  "video/mp4": "mp4",
  "video/webm": "webm",
};

/**
 * A name for a file that arrived without one.
 *
 * A pasted image from a clipboard is a blob with a type and no filename at all. The node refuses an empty
 * name, and it should: a nameless attachment is a row nobody can recognise later. So one is derived from
 * what is known — the moment it was pasted and, more usefully, the type.
 */
export function nameForPastedFile(mime: string, at: Date): string {
  const type = mime.trim().toLowerCase().split(";")[0]?.trim() ?? "";
  // Falling back to the subtype rather than to "bin": a refused type is refused by `clientAccepts` anyway,
  // and a name that says what the file claimed to be is more use in that message than a generic one.
  const extension = PASTED_EXTENSIONS[type] ?? type.split("/").at(1) ?? "bin";
  // Colons are not legal in a Windows filename and the timestamp is ISO and UTC, so they are removed rather
  // than escaped: the name only has to be distinct and readable.
  const stamp = at.toISOString().slice(0, 19).replaceAll(":", "-");
  return `pasted-${stamp}.${extension}`;
}

/**
 * Base64 for an uploaded file.
 *
 * Chunked because a 25 MB file spread through `String.fromCharCode(...bytes)` overflows the argument limit
 * and throws — the failure being a stack error rather than anything to do with the file.
 */
export function toBase64(bytes: Uint8Array, chunkBytes = 32_768): string {
  let binary = "";
  for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkBytes));
  }
  return btoa(binary);
}
