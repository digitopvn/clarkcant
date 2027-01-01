import { useCallback, useReducer, useRef, useState } from "react";

import type { GatewayClient } from "./api.ts";
import {
  attachmentReducer,
  clientAccepts,
  nameForPastedFile,
  PICTURE_TYPE_UNSUPPORTED,
  toBase64,
  type AttachmentChip,
  type ChipSource,
} from "./attachments.ts";
import type { MessageKey } from "./i18n/messages.ts";
import { ATTACHMENT_LIMITS, classifyAttachment, type AttachmentRefusalCode } from "@clarkcant/contracts";
import { refusalReason } from "./node-view-refusal.ts";

/** Why a chip failed: the code the node or the client gave, when there is one, beside its own (English) sentence. */
interface Failure {
  code?: string | undefined;
  message: string;
}

function failureOf(cause: unknown): Failure {
  const code = typeof cause === "object" && cause !== null && "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
  return { code, message: refusalReason(cause) };
}

/** A carried file whose bytes could not be read again, from the conversation left behind or from the person's disk. */
const NOT_READ_BACK = "CARRY_NOT_READ_BACK";

/** The node's refusals, each said in the person's language: the node's and the client's own sentences are English. */
const REFUSAL_KEYS: Readonly<Record<AttachmentRefusalCode | typeof PICTURE_TYPE_UNSUPPORTED, MessageKey>> = {
  [PICTURE_TYPE_UNSUPPORTED]: "shell.attachment.refused.pictureType",
  ATTACHMENT_NAME_NOT_ALLOWED: "shell.attachment.refused.name",
  ATTACHMENT_TYPE_UNSUPPORTED: "shell.attachment.refused.typeUnsupported",
  ATTACHMENT_TYPE_MISMATCH: "shell.attachment.refused.typeMismatch",
  ATTACHMENT_TOO_LARGE: "shell.attachment.refused.tooLarge",
  ATTACHMENT_QUOTA_EXCEEDED: "shell.attachment.refused.quota",
};

/** A refusal in the person's language, or nothing for a failure that is not one of the known ones. */
function refusalWords(code: string | undefined, t: (key: MessageKey) => string): string | undefined {
  if (code === undefined || !Object.hasOwn(REFUSAL_KEYS, code)) return undefined;
  return t(REFUSAL_KEYS[code as keyof typeof REFUSAL_KEYS]).replace("{max}", String(ATTACHMENT_LIMITS.maxBytes / 1_048_576));
}

/** An ordered selection can require a fresh grant for its last file after earlier uploads finish. */
type ConfirmLast = (target: string) => Promise<boolean>;

export interface AttachmentComposerState {
  /**
   * Files on their way to the node, as chips above the input.
   *
   * Held here rather than inside the composer form because sending has to read them and clear
   * them, and a chip that outlives the message it belonged to is a file the person thinks they
   * sent twice.
   */
  chips: readonly AttachmentChip[];
  dispatchChips: React.Dispatch<Parameters<typeof attachmentReducer>[1]>;
  /** Whether a file is being dragged over the composer, which is what draws the drop target. */
  dragging: boolean;
  setDragging: (dragging: boolean) => void;
  /**
   * Take files into the composer, one chip at a time.
   *
   * Every route in — the picker, a drop, a paste — comes through here, so the rules are applied
   * once. A file the client already knows the node will refuse gets a failed chip and no request
   * at all: uploading 30 MB to be told the ceiling is 25 would spend the person's bandwidth to
   * tell them something known in advance.
   *
   * The conversation is created first when there is none. An attachment belongs to a conversation,
   * and one uploaded into nothing could never be sent.
   *
   * Answers what became of each file, in the order given, once none of them is on its way any more.
   */
  addFiles: (
    files: readonly File[],
    confirmLast?: ConfirmLast,
    replacing?: string,
    /** Where they came from: one for all of them, or one for each in the same order. */
    source?: ChipSource | readonly ChipSource[],
  ) => Promise<readonly AddedFile[]>;
  /**
   * Send the files that are still only in this browser to the node, all of them or the chips named. Nothing leaves the
   * page before this. Answers what became of each, in the order asked for.
   */
  uploadHeld: (ids?: readonly string[]) => Promise<readonly AddedFile[]>;
  /**
   * Take a file off the message. One on its way to the node is cancelled there too, so that neither half of it nor a
   * finished copy is left behind.
   */
  removeChip: (id: string) => void;
  /**
   * Put a file the node already stores as an attachment of this conversation into the composer — a widget's finalized
   * artifact, attached through the broker. A ready chip, because the bytes are stored; the person still decides
   * whether the message carries it, and can remove it like any other chip.
   */
  addStored: (attachment: { attachmentId: string; filename: string; mime: string; sizeBytes: number }) => void;
  /**
   * Bring files attached for the next message into a new conversation, after a restart left the one they were stored
   * in: a sentence such as "cuộc trò chuyện mới", answered late, while the person was already attaching the file for
   * what they type next. A stored file belongs to the conversation it was uploaded into, and the node refuses it in any
   * other (`resolveAttachmentRefs`), so each one is read back and stored again, exactly as if it had been attached
   * after the restart. A file still uploading when the restart lands is stored again from the bytes it was uploading.
   * One that cannot be read or stored again stays as a failed chip saying why, in the person's language.
   */
  carryOver: (chips: readonly AttachmentChip[]) => void;
}

export interface AttachmentComposerDeps {
  client: GatewayClient;
  conversationId: string | undefined;
  onConversationCreated: (conversationId: string) => void;
  onErrorCleared: () => void;
  /**
   * The translator for the current UI language, passed rather than read via `useT()`: this hook is
   * called directly from `Conversation`'s own body, before `Conversation`'s `<LocaleProvider>` — a
   * child of its return, not an ancestor of it — is mounted.
   */
  t: (key: MessageKey) => string;
  /**
   * A browser signed in to a node on another computer: a picked file waits in the page until `uploadHeld`, so the
   * person sees which computer it would go to before any of it does.
   */
  holdFiles?: boolean;
  /** What a reopened page remembers of the files that were waiting on it. */
  remembered?: readonly AttachmentChip[];
}

const NOTHING_REMEMBERED: readonly AttachmentChip[] = [];

/** A name for one upload. Not `randomUUID`, which a page opened over plain http does not have. */
function newUploadId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `up_${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * What became of a file given to the composer: it is with the message, or it is not and its chip says why, or it was
 * taken off before that was known.
 */
export type AddedFile = { state: "added" } | { state: "failed"; reason: string } | { state: "removed" };

/** How much of a text file the page shows for the person to recognise it by. */
const PEEK_CHARS = 160;

function isText(mime: string): boolean {
  return mime.startsWith("text/") || mime === "application/json";
}

export function useAttachmentComposer({
  client,
  conversationId,
  onConversationCreated,
  onErrorCleared,
  t,
  holdFiles = false,
  remembered = NOTHING_REMEMBERED,
}: AttachmentComposerDeps): AttachmentComposerState {
  const [chips, dispatchChips] = useReducer(attachmentReducer, remembered);
  const [dragging, setDragging] = useState(false);
  // Two additions in the same millisecond still have separate previews and upload receipts.
  const nextChip = useRef(0);
  /**
   * Where each chip still being stored reads its bytes from, by chip id: what lets a restart carry a file that is still
   * uploading into the conversation it left (`carryOver`), from the same bytes, instead of dropping it.
   */
  // A null entry is bound to this conversation and must never be carried while awaiting approval.
  const uploading = useRef(new Map<string, (() => Promise<Uint8Array>) | null>());
  /**
   * The attachment each chip was stored as, by chip id. The chip list a restart carries can be one render old, still
   * showing as uploading a file that has just been stored; this is where `carryOver` finds it, to read it back.
   */
  const storedAs = useRef(new Map<string, string>());
  /** The files behind the chips that are still `local`, by chip id. */
  const held = useRef(new Map<string, File>());
  /** The upload each chip is on now, by chip id, so removing the chip can cancel it here and on the node. */
  const inFlight = useRef(new Map<string, { uploadId: string; abort: () => void }>());
  /**
   * Uploads whose answer never came back, by chip id. The node may have stored any of them before the connection
   * dropped, so each is taken back before the file is sent again or when it is taken off the message.
   */
  const unanswered = useRef(new Map<string, Set<string>>());
  const takeBack = useCallback(
    (chipId: string): void => {
      for (const uploadId of unanswered.current.get(chipId) ?? []) {
        // Kept until the node has answered, so a retry that is offline too leaves it for the next one.
        void client.cancelUpload(uploadId).then(
          () => unanswered.current.get(chipId)?.delete(uploadId),
          () => undefined,
        );
      }
    },
    [client],
  );

  /**
   * Store the chips' bytes in `target`, creating the conversation first when there is none. An attachment belongs to a
   * conversation, and one uploaded into nothing could never be sent. `explain` turns a failure into what its chip says.
   */
  const store = useCallback(
    async (
      considered: readonly { chip: AttachmentChip; bytes: () => Promise<Uint8Array> }[],
      target: string | undefined,
      explain: (failure: Failure) => string,
      confirmLast?: ConfirmLast,
    ): Promise<ReadonlyMap<string, AddedFile>> => {
      /** By chip id. A chip with no entry was taken off the message before its turn came. */
      const became = new Map<string, AddedFile>();
      if (considered.length === 0) return became;
      const failed = (chip: AttachmentChip, reason: string): void => {
        dispatchChips({ type: "failed", id: chip.id, reason });
        became.set(chip.id, { state: "failed", reason });
      };
      const notStored = (chip: AttachmentChip, cause: unknown): void => {
        // `fetch` rejects with a TypeError when no answer came back: nothing was refused, and the file is still here.
        if (cause instanceof TypeError && held.current.has(chip.id)) {
          const upload = inFlight.current.get(chip.id);
          if (upload !== undefined) {
            const lost = unanswered.current.get(chip.id) ?? new Set<string>();
            unanswered.current.set(chip.id, lost.add(upload.uploadId));
          }
          const reason = t("webAccess.files.notUploaded");
          dispatchChips({ type: "held", id: chip.id, reason });
          became.set(chip.id, { state: "failed", reason });
        } else {
          failed(chip, explain(failureOf(cause)));
        }
      };
      // Registered before the first wait, so a restart landing at any point of the upload finds where the bytes are.
      const last = confirmLast ? considered.at(-1)?.chip : undefined;
      for (const { chip, bytes } of considered) uploading.current.set(chip.id, chip === last ? null : bytes);
      if (target === undefined) {
        try {
          target = (await client.createConversation("Conversation")).conversationId;
          onConversationCreated(target);
        } catch (cause) {
          for (const { chip } of considered) {
            uploading.current.delete(chip.id);
            notStored(chip, cause);
          }
          return became;
        }
      }

      for (const { chip, bytes } of considered) {
        // Taken off the message while an earlier file was uploading: its turn never comes.
        if (!uploading.current.has(chip.id)) continue;
        try {
          const refused = clientAccepts({ filename: chip.filename, mime: chip.mime, sizeBytes: chip.sizeBytes });
          if (!refused.ok) {
            failed(chip, explain(refused));
            continue;
          }
          const contentBase64 = toBase64(await bytes());
          if (chip === last && confirmLast) {
            const canFinish = () => uploading.current.has(chip.id) &&
              considered.every(({ chip: other }) => other === last || storedAs.current.has(other.id));
            // A restart can invalidate the whole selection while the grant is being checked.
            if (!canFinish() || !(await confirmLast(target)) || !canFinish()) {
              dispatchChips({ type: "remove", id: chip.id });
              continue;
            }
          }
          // Reading a large file takes a moment, and the person may have changed their mind in it.
          if (!uploading.current.has(chip.id)) continue;
          takeBack(chip.id);
          const uploadId = newUploadId();
          const controller = new AbortController();
          inFlight.current.set(chip.id, { uploadId, abort: () => controller.abort() });
          const stored = await client.uploadAttachment(
            { conversationId: target, filename: chip.filename, mime: chip.mime, contentBase64, uploadId },
            { signal: controller.signal },
          );
          storedAs.current.set(chip.id, stored.attachmentId);
          dispatchChips({ type: "stored", id: chip.id, attachmentId: stored.attachmentId });
          became.set(chip.id, { state: "added" });
          held.current.delete(chip.id);
        } catch (cause) {
          // Taken off the message while it was uploading, which is what ended the upload.
          if (uploading.current.has(chip.id)) notStored(chip, cause);
        } finally {
          uploading.current.delete(chip.id);
          inFlight.current.delete(chip.id);
        }
      }
      return became;
    },
    [client, onConversationCreated, t, takeBack],
  );

  const addFiles = useCallback(
    async (
      files: readonly File[], confirmLast?: ConfirmLast, replacing?: string, source?: ChipSource | readonly ChipSource[],
    ): Promise<readonly AddedFile[]> => {
      if (files.length === 0) return [];
      onErrorCleared();
      for (const id of held.current.keys()) if (!chips.some((chip) => chip.id === id)) held.current.delete(id);

      const stamped = new Date();
      // The files a reopened page is asking for: the one the person was shown a button for, or one of the same name.
      const wanted = chips.filter((chip) => chip.state === "again");
      const answers = files.map((file): string | undefined => {
        const index = wanted.findIndex((chip) => (files.length === 1 && chip.id === replacing) || chip.filename === file.name);
        return index === -1 ? undefined : wanted.splice(index, 1)[0]?.id;
      });
      const replaced = answers.filter((id) => id !== undefined).length;
      const room = Math.max(0, ATTACHMENT_LIMITS.maxPerMessage - (chips.length - replaced));
      const hold = holdFiles && confirmLast === undefined;
      if (confirmLast && (!conversationId || files.length > room)) return files.map(() => ({ state: "removed" }));
      const additions: AttachmentChip[] = files.map((file, index) => {
        // A pasted file often arrives with no name at all, and the node refuses an empty one —
        // rightly, since a nameless attachment is a row nobody can recognise later.
        const filename = file.name === "" ? nameForPastedFile(file.type, stamped) : file.name;
        const info = { filename, mime: file.type, sizeBytes: file.size };
        const preview = index < room && classifyAttachment(info) === "image" && clientAccepts(info).ok;
        const from = source !== undefined && "way" in source ? source : source?.[index];
        return {
          id: `chip_${++nextChip.current}`, ...info, state: hold ? "local" : "checking",
          localImage: preview ? file : undefined, source: from,
        };
      });
      for (const [index, chip] of additions.entries()) {
        const id = answers[index];
        if (id !== undefined) dispatchChips({ type: "replaced", id, chip });
      }
      const appended = additions.filter((_chip, index) => answers[index] === undefined);
      if (appended.length > 0) dispatchChips({ type: "add", chips: appended });

      const became = new Map<string, AddedFile>();
      const outcomes = (): readonly AddedFile[] => additions.map((chip) => became.get(chip.id) ?? { state: "removed" });
      const failed = (chip: AttachmentChip, reason: string): void => {
        dispatchChips({ type: "failed", id: chip.id, reason });
        became.set(chip.id, { state: "failed", reason });
      };
      // Where a chip can still become ready. Past this, the message could not carry them anyway.
      for (const chip of additions.slice(room)) {
        failed(chip, t("shell.attachment.tooMany").replace("{max}", String(ATTACHMENT_LIMITS.maxPerMessage)));
      }
      if (hold) {
        for (const [index, chip] of additions.slice(0, room).entries()) {
          const file = files[index];
          if (file === undefined) continue;
          // Known here already, so it is said now rather than after the person has agreed to send it.
          const accepted = clientAccepts(chip);
          if (!accepted.ok) {
            failed(chip, refusalWords(accepted.code, t) ?? accepted.message);
            continue;
          }
          held.current.set(chip.id, file);
          became.set(chip.id, { state: "added" });
          if (isText(chip.mime)) {
            void file
              .slice(0, PEEK_CHARS * 4)
              .text()
              .then((text) => dispatchChips({ type: "peeked", id: chip.id, text: text.slice(0, PEEK_CHARS) }))
              .catch(() => undefined);
          }
        }
        return outcomes();
      }
      const considered = additions.slice(0, room).flatMap((chip, index) => {
        const file = files[index];
        return file === undefined ? [] : [{ chip, bytes: async () => new Uint8Array(await file.arrayBuffer()) }];
      });
      const stored = await store(considered, conversationId, (failure) => refusalWords(failure.code, t) ?? failure.message, confirmLast);
      for (const [id, outcome] of stored) became.set(id, outcome);
      return outcomes();
    },
    [chips, conversationId, holdFiles, onErrorCleared, store, t],
  );

  const uploadHeld = useCallback(async (ids?: readonly string[]): Promise<readonly AddedFile[]> => {
    const considered = chips.flatMap((chip) => {
      const file = chip.state === "local" && ids?.includes(chip.id) !== false ? held.current.get(chip.id) : undefined;
      return file === undefined ? [] : [{ chip, bytes: async () => new Uint8Array(await file.arrayBuffer()) }];
    });
    const outcomes = (became?: ReadonlyMap<string, AddedFile>): readonly AddedFile[] =>
      (ids ?? considered.map(({ chip }) => chip.id)).map((id) => became?.get(id) ?? { state: "removed" });
    if (considered.length === 0) return outcomes();
    onErrorCleared();
    dispatchChips({ type: "uploading", ids: considered.map(({ chip }) => chip.id) });
    return outcomes(await store(considered, conversationId, (failure) => refusalWords(failure.code, t) ?? failure.message));
  }, [chips, conversationId, onErrorCleared, store, t]);

  const removeChip = useCallback(
    (id: string) => {
      const upload = inFlight.current.get(id);
      uploading.current.delete(id);
      held.current.delete(id);
      dispatchChips({ type: "remove", id });
      takeBack(id);
      if (upload === undefined) return;
      upload.abort();
      // The node may have read all of it already. An older node has no such route and keeps an unsent file, as it did.
      void client.cancelUpload(upload.uploadId).catch(() => undefined);
    },
    [client, takeBack],
  );

  const carryOver = useCallback(
    (carried: readonly AttachmentChip[]) => {
      /*
       * A ready file is read back from the conversation left behind. One still uploading there is stored again from the
       * same bytes its upload reads, so it is not lost with the conversation it was on its way to. A failed chip already
       * said why and stays behind.
       */
      const readBack = (attachmentId: string) => async (): Promise<Uint8Array> =>
        new Uint8Array(await (await client.attachmentBlob(attachmentId)).arrayBuffer());
      type Source = { chip: AttachmentChip; bytes: (() => Promise<Uint8Array>) | undefined; kept?: true };
      const sources = carried.flatMap((chip): Source[] => {
        if (chip.state === "failed") return [];
        // Never left this browser, so there is nothing to store again: it goes on waiting beside the new message.
        if (chip.state === "local" || chip.state === "again") return [{ chip, bytes: undefined, kept: true }];
        if (uploading.current.get(chip.id) === null) {
          // Revoke the original queue too, even before the new conversation renders.
          uploading.current.delete(chip.id);
          return [];
        }
        // A chip one render old can still show as uploading a file that has just been stored: read that one back too.
        const attachmentId = chip.attachmentId ?? storedAs.current.get(chip.id);
        const bytes = uploading.current.get(chip.id) ?? (attachmentId === undefined ? undefined : readBack(attachmentId));
        return [{ chip, bytes }];
      });
      // Everything stored before this restart belongs to the conversation it left, whose chips are gone now.
      storedAs.current.clear();
      if (sources.length === 0) return;
      // Checking again until stored in the new conversation, so a send waits for it rather than leaving it behind.
      const again = sources.map(({ chip, kept }): AttachmentChip =>
        kept === true
          ? chip
          : {
              id: `chip_${++nextChip.current}`,
              filename: chip.filename,
              mime: chip.mime,
              sizeBytes: chip.sizeBytes,
              localImage: chip.localImage,
              source: chip.source,
              pinned: chip.pinned,
              state: "checking",
            },
      );
      dispatchChips({ type: "add", chips: again });
      const considered = sources.flatMap(({ bytes, kept }, index) => {
        const chip = again[index];
        if (chip === undefined || kept === true) return [];
        if (bytes === undefined) {
          // Nothing left to read it from: said on its chip rather than the file vanishing without a word.
          dispatchChips({ type: "failed", id: chip.id, reason: t("shell.attachment.notCarried") });
          return [];
        }
        const readAgain = async (): Promise<Uint8Array> => {
          try {
            return await bytes();
          } catch {
            // Whatever threw — the node, the connection, the person's disk — the file could not be read again.
            throw Object.assign(new Error("a carried file could not be read again"), { code: NOT_READ_BACK });
          }
        };
        return [{ chip, bytes: readAgain }];
      });
      // Every reason a carried chip gives is in the person's language; the node's and the client's sentences are English.
      const explain = (failure: Failure): string =>
        failure.code === NOT_READ_BACK ? t("shell.attachment.notReadBack") : (refusalWords(failure.code, t) ?? t("shell.attachment.notStored"));
      // A new conversation, never the one in view: the restart that called this has just left it.
      void store(considered, undefined, explain);
    },
    [client, store, t],
  );

  const addStored = useCallback(
    (attachment: { attachmentId: string; filename: string; mime: string; sizeBytes: number }) => {
      onErrorCleared();
      const chip: AttachmentChip = {
        id: `chip_${++nextChip.current}`,
        filename: attachment.filename,
        mime: attachment.mime,
        sizeBytes: attachment.sizeBytes,
        state: "checking",
      };
      dispatchChips({ type: "add", chips: [chip] });
      // The same ceiling a picked file meets: a message carries at most this many, however they arrived.
      if (chips.filter((entry) => entry.state !== "failed").length >= ATTACHMENT_LIMITS.maxPerMessage) {
        dispatchChips({
          type: "failed",
          id: chip.id,
          reason: t("shell.attachment.tooMany").replace("{max}", String(ATTACHMENT_LIMITS.maxPerMessage)),
        });
        return;
      }
      dispatchChips({ type: "stored", id: chip.id, attachmentId: attachment.attachmentId });
    },
    [chips, onErrorCleared, t],
  );

  return { chips, dispatchChips, dragging, setDragging, addFiles, uploadHeld, removeChip, addStored, carryOver };
}
