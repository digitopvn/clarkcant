import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from "react";

import { MESSAGE_TEXT_MAX_CHARS, referenceToken, type PhotoEdits } from "@clarkcant/contracts";

import type { GatewayClient, Timeline } from "./api.ts";
import { carriesMessage, formatFileSize, heldFiles, readyAttachmentIds, splitRefused, voiceAttachments, type AttachmentChip, type ChipSource, type VoiceAttachments } from "./attachments.ts";
import { ComposerMirror, useComposerMirror } from "./composer-mirror.tsx";
import { COMPOSER_LISTBOX_ID, ComposerSuggestions, composerOptionId } from "./composer-suggestions.tsx";
import { fillMessage } from "./i18n/fill-message.ts";
import { useLocale, useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import { LocalPhotoEditor, canEditPhoto, canOpenPhoto, opensAsPhoto, type PhotoCommand, type PhotoHistories, type PhotoServiceAccess } from "./LocalPhotoEditor.tsx";
import { lastSentPhotos, offerPhotoEdits } from "./photo-commands.ts";
import type { PhotoOutcome } from "./photo-edits.ts";
import { PhotoEditRecovery } from "./PhotoEditRecovery.tsx";
import { RefusedFiles } from "./refused-files.tsx";
import { latestTurnMetrics, statuslineParts } from "./statusline.ts";
import { onItsWay, photoCommandTarget, typedPhotoCommand } from "./typed-photo-edit.ts";
import type { ActiveModel } from "./use-active-model.ts";
import type { AddedFile } from "./use-attachment-composer.ts";
import type { ComposerReferencesState } from "./use-composer-references.ts";
import { modelSwitchShortcut } from "./use-model-alias.ts";
import type { PhotoVoiceClient } from "./use-photo-voice.ts";
import { useObjectUrls } from "./use-object-urls.ts";
import { useScreenShape } from "./workspace/projection/screen-shape.ts";

export interface UploadDestination {
  label: string;
  /** Whether this page may be open on the very computer Clark runs on, so it must not call that another one. */
  maybeHere: boolean;
  upload: () => void;
}

export interface ConversationComposerBarProps {
  composerWrap: RefObject<HTMLDivElement | null>;
  composerInput: RefObject<HTMLTextAreaElement | null>;
  attachmentInput: RefObject<HTMLInputElement | null>;
  dragging: boolean;
  setDragging: (dragging: boolean) => void;
  /** `replacing` is the chip whose file a reopened page asked for again. */
  addFiles: (files: readonly File[], confirmLast?: undefined, replacing?: string, source?: ChipSource) => Promise<readonly AddedFile[] | undefined>;
  /**
   * Where files that are still only in this browser would go: the name of the computer Clark runs on. Absent when a
   * picked file goes to the node at once, because this page has no other computer to tell apart.
   */
  destination?: UploadDestination | undefined;
  chips: readonly AttachmentChip[];
  /** The number drawn on a file, the same one its row in the context tray has. Without it, its place in the list. */
  chipNumber?: ((id: string) => number | undefined) | undefined;
  /** The files are still here because a command answered the last message, and commands carry no files. */
  chipsKept?: boolean;
  onMoveChip?: ((id: string, by: -1 | 1) => void) | undefined;
  /** Keep a file for the messages after this one too, or stop keeping it. */
  onPinChip?: ((id: string, pinned: boolean) => void) | undefined;
  onRemoveChip: (id: string) => void;
  /** The `/` and `@` picker, and the references chosen with it. */
  references?: ComposerReferencesState;
  draft: string;
  setDraft: (draft: string) => void;
  placeholder: string;
  busy: boolean;
  onSubmit: () => void;
  /** Stops the reply being written. While a reply is being written, Send becomes Stop in the same place. */
  onStop: () => void;
  onOpenVoice: () => void;
  voiceOpening?: boolean;
  photoVoiceClient?: PhotoVoiceClient | undefined;
  /** The node's image service, for photos attached to this conversation. */
  photoService?: (PhotoServiceAccess & { client: GatewayClient }) | undefined;
  onOpenVoiceWithProject?: (() => void) | undefined;
  onOpenVoiceWithFiles?: (files: VoiceAttachments) => void;
  modelAlias: string | undefined;
  /** What that alias stands for; the statusline leaves out the model id only when the two are the same model. */
  aliasModel?: { provider: string; modelId: string } | undefined;
  modelNote: string;
  /** The model the next turn runs and its thinking level, drawn first on the statusline. */
  activeModel?: ActiveModel | null | undefined;
  error: string | undefined;
  messages: Timeline["messages"];
}

/**
 * One of the composer's buttons drawn as a line icon, in the same box and stroke as the header's. The button's own label
 * names it, so the icon is hidden from assistive technology, and it draws in the button's text colour so it follows the
 * theme and forced colours.
 */
function LineIcon({ name, children }: { name: string; children: ReactNode }): ReactElement {
  return (
    <svg className="cc-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-icon={name}>
      {children}
    </svg>
  );
}

/**
 * Straight to the camera of a phone or a tablet, which the system opens and asks about itself: this page gets the one
 * photo that was taken and never the camera. On a desktop it would open the same dialog as the button beside it.
 */
function CameraButton({ onTaken }: { onTaken: (photos: readonly File[]) => void }): ReactElement {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        hidden
        data-attachment-camera-input="true"
        onChange={(event) => {
          const taken = [...(event.target.files ?? [])];
          event.target.value = "";
          onTaken(taken);
        }}
      />
      <button type="button" className="cc-icon-btn" aria-label={t("composer.camera")} title={t("composer.camera")} data-attachment-camera="true" onClick={() => input.current?.click()}>
        <LineIcon name="camera">
          <path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
          <circle cx="12" cy="13" r="3.5" />
        </LineIcon>
      </button>
    </>
  );
}

/** A still first frame even for animated PNG, WebP or GIF. Only the preview is resized, to twice its display size. */
export async function thumbnailUrl(file: Blob, signal: AbortSignal): Promise<string> {
  const frame = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    signal.throwIfAborted();
    const scale = Math.min(1, 144 / frame.width, 88 / frame.height);
    canvas.width = Math.max(1, Math.round(frame.width * scale));
    canvas.height = Math.max(1, Math.round(frame.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Cannot draw an attachment preview");
    context.drawImage(frame, 0, 0, canvas.width, canvas.height);
  } finally {
    frame.close();
  }
  const thumbnail = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  if (!thumbnail) throw new Error("Cannot encode an attachment preview");
  return URL.createObjectURL(thumbnail);
}

function AttachmentList({
  chips, chipNumber, onMoveChip, onPinChip, onRemoveChip, composerInput, preview, onEdit, onPickAgain,
}: Pick<ConversationComposerBarProps, "chips" | "chipNumber" | "onMoveChip" | "onPinChip" | "onRemoveChip" | "composerInput"> & {
  preview: (id: string) => string | undefined;
  onEdit: (chip: AttachmentChip) => void;
  onPickAgain: (chip: AttachmentChip) => void;
}): ReactElement {
  const t = useT();
  const [movedId, setMovedId] = useState<string>();
  const restoreFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    // Reordering a keyed row can take its focused button out of the DOM and back in.
    const target = restoreFocus.current;
    restoreFocus.current = null;
    target?.focus();
    target?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [chips]);
  const movedIndex = chips.findIndex((chip) => chip.id === movedId);
  const moved = chips[movedIndex];
  return (
    <>
      <ol className="cc-attachment-list" aria-label={t("composer.attachments.order")}>
        {chips.map((chip, index) => {
          const url = chip.localImage === undefined ? undefined : preview(chip.id);
          const position = fillMessage(t("composer.attachments.position"), { index: index + 1, count: chips.length });
          const number = chipNumber === undefined ? (chips.length > 1 ? index + 1 : undefined) : chipNumber(chip.id);
          return (
            <li key={chip.id} className="cc-tray-chip" data-attachment-chip={chip.filename} data-attachment-state={chip.state}>
              {number !== undefined && <span className="cc-chip-index" aria-hidden="true">{number}</span>}
              {url !== undefined && (
                <img className="cc-chip-preview" src={url} alt="" draggable={false} onError={(event) => { event.currentTarget.hidden = true; }} />
              )}
              <span className="cc-chip-info">
                <bdi className="cc-chip-name" title={chip.filename}>{chip.filename}</bdi>
                <span className="cc-chip-size">{formatFileSize(chip.sizeBytes)}</span>
                {chip.state === "checking" && <span className="cc-chip-size">{t("composer.attachments.uploading")}</span>}
                {chip.state === "local" && <span className="cc-chip-size">{t("webAccess.files.local")}</span>}
                {chip.source?.app !== undefined && <span className="cc-chip-size" data-attachment-source>{fillMessage(t("desk.from"), { app: chip.source.app })}</span>}
                {chip.source?.of !== undefined && <span className="cc-chip-size" data-attachment-cut-from>{fillMessage(t("composer.attachments.cutFrom"), { name: chip.source.of })}</span>}
                {chip.pinned === true && <span className="cc-chip-size" data-attachment-pinned>{t("tray.pinnedState")}</span>}
              </span>
              {chip.state === "again" && (
                <button
                  type="button"
                  className="cc-chip-pick"
                  data-attachment-pick-again={chip.id}
                  aria-label={fillMessage(t("webAccess.files.pickAgain"), { name: chip.filename })}
                  onClick={() => onPickAgain(chip)}
                >
                  {t("webAccess.files.pickAgainShort")}
                </button>
              )}
              {canOpenPhoto(chip) && (
                <button
                  type="button"
                  data-photo-edit={chip.id}
                  title={t("photo.title")}
                  aria-label={fillMessage(t("photo.edit"), { name: chip.filename })}
                  aria-description={position}
                  onClick={() => onEdit(chip)}
                >
                  <LineIcon name="adjust">
                    <path d="M4 7h5m4 0h7M4 17h9m4 0h3" />
                    <circle cx="11" cy="7" r="2" /><circle cx="15" cy="17" r="2" />
                  </LineIcon>
                </button>
              )}
              {chips.length > 1 && onMoveChip !== undefined && ([-1, 1] as const).map((by) => {
                const blocked = index + by < 0 || index + by >= chips.length;
                const label = fillMessage(t(by < 0 ? "composer.attachments.earlier" : "composer.attachments.later"), { name: chip.filename });
                return (
                  <button
                    key={by}
                    type="button"
                    className="cc-chip-move"
                    aria-label={label}
                    aria-description={position}
                    title={label}
                    aria-disabled={blocked}
                    onClick={(event) => {
                      if (blocked) return;
                      restoreFocus.current = event.currentTarget;
                      setMovedId(chip.id);
                      onMoveChip(chip.id, by);
                    }}
                  >
                    <LineIcon name={by < 0 ? "earlier" : "later"}>
                      <path d={by < 0 ? "M15 18l-6-6 6-6" : "M9 6l6 6-6 6"} />
                    </LineIcon>
                  </button>
                );
              })}
              {onPinChip !== undefined && (chip.state === "ready" || chip.state === "checking") && (
                <button
                  type="button"
                  className="cc-chip-move"
                  data-attachment-pin={chip.pinned === true ? "on" : "off"}
                  aria-label={fillMessage(t("desk.itemAction"), { action: t(chip.pinned === true ? "tray.unpin" : "tray.pin"), name: chip.filename })}
                  title={t(chip.pinned === true ? "tray.unpin" : "tray.pin")}
                  onClick={() => onPinChip(chip.id, chip.pinned !== true)}
                >
                  <LineIcon name="pin">
                    <path d="M12 16v6M8 3h8l-1 7 3 3v3H6v-3l3-3z" fill={chip.pinned === true ? "currentColor" : "none"} />
                  </LineIcon>
                </button>
              )}
              <button
                type="button"
                className="cc-chip-remove"
                aria-label={fillMessage(t(chip.state === "checking" ? "webAccess.files.cancelUpload" : "composer.attachments.remove"), { name: chip.filename })}
                aria-description={chips.length > 1 ? position : undefined}
                data-attachment-remove={chip.id}
                onClick={(event) => {
                  const row = event.currentTarget.closest("li");
                  const next = row?.nextElementSibling ?? row?.previousElementSibling;
                  if (next) restoreFocus.current = next.querySelector("[data-attachment-remove]");
                  else composerInput.current?.focus();
                  onRemoveChip(chip.id);
                }}
              >
                <LineIcon name="remove"><path d="m6 6 12 12M18 6 6 18" /></LineIcon>
              </button>
              {(chip.state === "failed" || chip.state === "local") && chip.reason !== undefined && <span className="cc-chip-reason">{chip.reason}</span>}
              {chip.state === "again" && <span className="cc-chip-reason">{t("webAccess.files.again")}</span>}
              {chip.state === "local" && chip.localText !== undefined && chip.localText !== "" && (
                <pre className="cc-chip-text" data-attachment-peek="true">{chip.localText}</pre>
              )}
            </li>
          );
        })}
      </ol>
      <span className="cc-sr-only" role="status">
        {moved && (
          <>
            <bdi>{moved.filename}</bdi>{" · "}
            {fillMessage(t("composer.attachments.position"), { index: movedIndex + 1, count: chips.length })}
          </>
        )}
      </span>
    </>
  );
}

/**
 * What becomes of files that have not left this browser, before any of them does.
 *
 * Three things a person cannot tell apart from a file's name: it is only on this screen, which computer it would be sent
 * to, and that the work asked for happens on that computer.
 */
function HeldFiles({ chips, destination }: { chips: readonly AttachmentChip[]; destination: UploadDestination }): ReactElement | null {
  const t = useT();
  const held = heldFiles(chips);
  if (held.ids.length === 0) return null;
  const node = destination.label;
  return (
    <>
      <p className="cc-transfer-title">{t("webAccess.files.title")}</p>
      <dl className="cc-transfer" data-transfer-pending={held.ids.length}>
        <dt>{t("webAccess.files.uploadLabel")}</dt>
        <dd data-transfer-destination={node}>
          {fillMessage(t("webAccess.files.uploadTo"), { size: formatFileSize(held.sizeBytes), node })}
        </dd>
        <dt>{t("webAccess.files.runLabel")}</dt>
        <dd>{fillMessage(t(destination.maybeHere ? "webAccess.files.runOnMaybeHere" : "webAccess.files.runOn"), { node })}</dd>
      </dl>
      <button type="button" className="cc-action" data-transfer-upload="true" onClick={destination.upload}>
        {fillMessage(t("webAccess.files.upload"), { node })}
      </button>
    </>
  );
}

/**
 * The composer: the drop target, attachment chips, the input itself, and the two lines of status
 * beneath it (the active model, and the statusline).
 *
 * Every route a file can enter by — the picker, a drop, a paste — reaches `addFiles`, so the
 * ceiling and mime rules are enforced once rather than three times that could drift apart.
 */
export function ConversationComposerBar({
  composerWrap,
  composerInput,
  attachmentInput,
  dragging,
  setDragging,
  addFiles,
  destination,
  chips,
  chipNumber,
  chipsKept = false,
  onMoveChip,
  onPinChip,
  onRemoveChip,
  references,
  draft,
  setDraft,
  placeholder,
  busy,
  onSubmit: send,
  onStop,
  onOpenVoice,
  voiceOpening = false,
  photoVoiceClient,
  photoService,
  onOpenVoiceWithProject,
  onOpenVoiceWithFiles,
  modelAlias,
  aliasModel,
  modelNote,
  activeModel,
  error,
  messages,
}: ConversationComposerBarProps): ReactElement {
  const t = useT();
  const locale = useLocale();
  // The node refuses a longer message whole; said here first, while the whole text is still in the box.
  const length = draft.trim().length;
  const tooLong = length > MESSAGE_TEXT_MAX_CHARS;
  const touched = useScreenShape() !== "desktop";
  const [editing, setEditing] = useState<AttachmentChip>();
  const [command, setCommand] = useState<PhotoCommand>();
  // A photo opened again from the node's own record of an edit. It is in no message, and stays one object so its
  // versions stay with it.
  const [reopened] = useState(() => new Map<string, AttachmentChip>());
  const [editorCloses, setEditorCloses] = useState(0);
  // The chip object survives reordering. Sending, removal or replacement retires its local revisions.
  const [histories] = useState((): PhotoHistories => new WeakMap());
  const stillHere = editing && (chips.includes(editing) || (photoService && reopened.get(editing.attachmentId ?? "") === editing));
  const selected = editing && stillHere && canOpenPhoto(editing) ? editing : undefined;
  const closeEditor = () => {
    setEditing(undefined);
    setCommand(undefined);
    setEditorCloses((count) => count + 1);
  };
  useLayoutEffect(() => {
    if (editing && !selected) closeEditor();
  }, [editing, selected]);
  const conversation = photoService?.conversationId;
  useLayoutEffect(() => {
    // Another conversation is another set of photos.
    reopened.clear();
  }, [conversation, reopened]);
  const [choosePhoto, setChoosePhoto] = useState(false);
  const editPhoto = (chip: AttachmentChip, asked = pendingCommand()) => {
    setChoosePhoto(false);
    if (asked) setDraft("");
    setCommand(asked);
    setEditing(chip);
  };
  /** A command that was sent before the photo was chosen, or uploaded, waits for that. */
  const pendingCommand = (): PhotoCommand | undefined => choosePhoto ? typedPhotoCommand(draft) : undefined;
  const onSubmit = () => {
    if (tooLong) return;
    const [only] = chips;
    const asked = references?.live.length ? undefined : typedPhotoCommand(draft);
    const target = asked && photoCommandTarget(chips);
    if (target) {
      if (target === "open") editPhoto(only!, asked);
      else setChoosePhoto(true);
      return;
    }
    if (only && /^(?:chỉnh ảnh này|edit this photo)[.!]?$/iu.test(draft.normalize("NFC").trim())) {
      if (chips.length === 1 && canEditPhoto(only) && !references?.live.length) {
        setDraft("");
        editPhoto(only);
      } else {
        setChoosePhoto(true);
      }
      return;
    }
    send();
  };
  /** A photo that is in no message being written, as one object for as long as this conversation is here. */
  const openedAgain = (photo: AttachmentChip & { attachmentId: string }): AttachmentChip => {
    const { attachmentId } = photo;
    const chip = chips.find((candidate) => candidate.attachmentId === attachmentId && canEditPhoto(candidate)) ?? reopened.get(attachmentId) ?? photo;
    if (!chips.includes(chip)) reopened.set(attachmentId, chip);
    return chip;
  };
  /**
   * Asked for through Clark with no editor open: the one photo here is opened with it, or the one the last message took
   * along, and the answer is what the editor did. An editor that is closed first answers that nothing was done.
   */
  const waiting = useRef<((outcome: PhotoOutcome) => void) | undefined>(undefined);
  const openForClark = async (edits: PhotoEdits): Promise<PhotoOutcome | undefined> => {
    if (editing) return undefined;
    const refused = (key: MessageKey): PhotoOutcome => ({ done: false, said: t(key) });
    const target = photoCommandTarget(chips);
    if (target === "choose") return refused(chips.length === 1 ? "photo.notHereYet" : "photo.openOne");
    let photo = target && chips[0];
    if (!photo) {
      const [sent, ...others] = photoService ? lastSentPhotos(messages) : [];
      if (!photoService || !sent) return undefined;
      if (others.length) return refused("photo.openOne");
      if (!opensAsPhoto(sent.mime)) return refused("photo.failed");
      const { attachmentId, filename, mime, sizeBytes } = sent;
      try {
        const localImage = await photoService.client.attachmentBlob(attachmentId);
        photo = openedAgain({ id: `sent-${attachmentId}`, filename, mime, sizeBytes, state: "ready", attachmentId, localImage });
      } catch {
        return refused("photo.failed");
      }
    }
    // The message that asked may still be leaving, with this photo in it. The photo stays open when it has gone.
    if (photo.attachmentId) reopened.set(photo.attachmentId, photo);
    return new Promise((resolve) => {
      // One that was still waiting is not left without an answer.
      closedFirst();
      waiting.current = resolve;
      editPhoto(photo, { edits, report: resolve });
    });
  };
  const clarkAsks = useRef(openForClark);
  useLayoutEffect(() => { clarkAsks.current = openForClark; });
  useEffect(() => offerPhotoEdits((edits) => clarkAsks.current(edits)), []);
  // Answering again after the editor did changes nothing.
  const closedFirst = () => waiting.current?.({ done: false, said: t("photo.closedFirst") });
  useEffect(() => { if (!editing) closedFirst(); }, [editing]);
  useEffect(() => closedFirst, []);
  /** The chip the file dialog was opened for, when it was opened to pick one file again. */
  const pickingFor = useRef<string | undefined>(undefined);
  const held = destination === undefined ? 0 : heldFiles(chips).ids.length;
  const sendLabel =
    held === 0 ? t("composer.send") : fillMessage(t("webAccess.files.sendWithUpload"), { count: held, node: destination?.label ?? "" });
  const { listed, refused } = splitRefused(chips);
  const files = voiceAttachments(listed);
  const fileCount = files?.attachmentIds.length ?? listed.length;
  // The voice picker borrows the same still previews. Stored widget files have no local bytes to preview.
  const images = new Map<string, Blob>();
  for (const chip of chips) if (chip.localImage !== undefined) images.set(chip.id, chip.localImage);
  const preview = useObjectUrls((id, signal) => thumbnailUrl(images.get(id)!, signal), [...images.keys()]);
  const mirror = useRef<HTMLDivElement>(null);
  useComposerMirror(composerInput, mirror, draft);
  return (
    <>
    {selected && (
      <LocalPhotoEditor key={selected.id} chip={selected} histories={histories} voiceClient={photoVoiceClient}
        service={photoService} command={command} onClose={closeEditor}
        onCrop={async (picture) => (await addFiles([picture], undefined, undefined, { way: "crop", of: selected.filename }))?.[0]} />
    )}
    <div
      className="cc-composer-wrap"
      ref={composerWrap}
      data-composer-drop={dragging ? "true" : "false"}
      onDragOver={(event) => {
        // `preventDefault` is what makes this element a drop target at all: without it the browser opens
        // the dropped file and the conversation is gone, which reads as the app having crashed.
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        void addFiles([...event.dataTransfer.files], undefined, undefined, { way: "drop" });
      }}
      onKeyDown={(event) => {
        // Escape stops a reply from anywhere in the composer, the button included. Only while one is being written,
        // so an idle Escape is left to whatever else listens for it.
        // A picker over the draft takes its own Escape first; that press does not also stop the reply.
        if (event.key === "Escape" && busy && !event.defaultPrevented) {
          event.preventDefault();
          onStop();
        }
      }}
      onPaste={(event) => {
        const pasted = [...event.clipboardData.files];
        // Text paste stays the browser's business; only a file is intercepted.
        if (pasted.length === 0) return;
        event.preventDefault();
        void addFiles(pasted, undefined, undefined, { way: "paste" });
      }}
    >
      {references === undefined || references.live.length === 0 ? null : (
        // What the message will carry besides its text, beside the files: the same row a person already reads before
        // sending. Removing a chip also takes its token out of the draft, so the two never disagree.
        <ul className="cc-tray" data-reference-chips="true" aria-label={t("composer.references.chips")}>
          {references.live.map((entry) => (
            <li key={entry.key} className="cc-reference-row">
              <span
                className="cc-tray-chip"
                data-reference-chip={entry.ref.label}
                data-reference-kind={entry.ref.kind}
              >
                <span className="cc-chip-name">{referenceToken(entry.ref)}</span>
                <button
                  type="button"
                  className="cc-chip-remove"
                  aria-label={t("composer.references.remove").replace("{label}", referenceToken(entry.ref))}
                  data-reference-remove={entry.ref.label}
                  onClick={() => references.remove(entry.key)}
                >
                  ×
                </button>
              </span>
              {onOpenVoiceWithProject && entry.ref.kind === "project" && references.live.length === 1 && !chips.length && (
                <button
                  type="button"
                  className="cc-action"
                  data-voice-project-open="true"
                  aria-description={referenceToken(entry.ref)}
                  disabled={busy || voiceOpening}
                  onClick={onOpenVoiceWithProject}
                >
                  {t("composer.references.voiceProject")}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {photoService && (
        <PhotoEditRecovery key={photoService.conversationId} client={photoService.client} conversationId={photoService.conversationId}
          tick={editorCloses}
          held={({ requestId, source }) => chips.some((chip) => chip.attachmentId === source.attachmentId &&
            histories.get(chip)?.edits.some(({ id }) => id === requestId))}
          onOpen={(photo) => editPhoto(openedAgain(photo), undefined)} />
      )}
      {chips.length === 0 ? null : (
        <div className="cc-tray" data-attachment-chips="true">
          {choosePhoto && <p className="cc-tray-note" role="status" data-photo-choose>
            {t(!chips.some(canEditPhoto) && chips.some(onItsWay) ? "photo.uploadFirst" : "photo.choose")}
          </p>}
          <RefusedFiles
            files={refused}
            onDismiss={() => {
              for (const chip of refused) onRemoveChip(chip.id);
              composerInput.current?.focus();
            }}
          />
          {listed.length > 0 && <AttachmentList chips={listed} chipNumber={chipNumber} onEdit={(chip) => editPhoto(chip)} onMoveChip={busy ? undefined : onMoveChip} onPinChip={onPinChip} onRemoveChip={onRemoveChip} composerInput={composerInput} preview={preview}
            onPickAgain={(chip) => {
              pickingFor.current = chip.id;
              attachmentInput.current?.click();
            }}
          />}
          {destination !== undefined && <HeldFiles chips={chips} destination={destination} />}
          {onOpenVoiceWithFiles !== undefined && listed.length > 0 && (
            <button
              type="button"
              className="cc-action"
              data-voice-attachments-open="true"
              disabled={files === undefined || busy}
              aria-description={files === undefined ? undefined : files.filenames.join(", ")}
              onClick={() => {
                if (files !== undefined && !busy) onOpenVoiceWithFiles(files);
              }}
            >
              {t(fileCount === 1 ? "composer.attachments.voiceOne" : "composer.attachments.voiceMany")
                .replace("{count}", String(fileCount))}
            </button>
          )}
          {onOpenVoiceWithFiles !== undefined && files === undefined && readyAttachmentIds(listed).length > 0 && listed.some((chip) => chip.state === "failed") && (
            <span className="cc-freshness" data-voice-attachments-why="true">{t("composer.attachments.voiceWaits")}</span>
          )}
          {onOpenVoiceWithFiles !== undefined && files !== undefined && fileCount > 1 && (
            <button
              type="button"
              className="cc-action"
              data-voice-picks-open="true"
              disabled={busy}
              aria-description={files.filenames.join(", ")}
              onClick={() => {
                const previews = new Map<string, string>();
                for (const chip of chips) {
                  const url = preview(chip.id);
                  if (url !== undefined && chip.attachmentId !== undefined) previews.set(chip.attachmentId, url);
                }
                onOpenVoiceWithFiles({ ...files, pickWhileSpeaking: true, previews });
              }}
            >
              {t("composer.attachments.pickWhileSpeaking")}
            </button>
          )}
        </div>
      )}
      {/* Beside the files it is about, so they are not mistaken for ones the last message carried. */}
      {chipsKept && chips.length > 0 ? (
        <p className="cc-tray-note" role="status" data-attachments-kept="true">
          {t("composer.attachments.keptForCommand")}
        </p>
      ) : null}
      {tooLong && (
        <p className="cc-tray-note" id="cc-composer-too-long" data-composer-too-long="true">
          {/* Only the sentence that does not change with every key is announced as it appears. */}
          <span role="status">{fillMessage(t("composer.tooLong"), { limit: new Intl.NumberFormat(locale).format(MESSAGE_TEXT_MAX_CHARS) })}</span>{" "}
          <span>{fillMessage(t("composer.tooLong.length"), { length: new Intl.NumberFormat(locale).format(length) })}</span>
        </p>
      )}
      {/* The ring, drawn under the composer so the light travels around its edge rather than across it. */}
      <div className="cc-composer-shell">
        <span className="cc-composer-glow" aria-hidden="true" />
        {references === undefined ? null : <ComposerSuggestions state={references} />}
        <form
          className="cc-composer"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmit();
          }}
        >
          <input
            ref={attachmentInput}
            type="file"
            multiple
            hidden
            data-attachment-input="true"
            onChange={(event) => {
              const chosen = [...(event.target.files ?? [])];
              // Cleared so choosing the same file twice in a row still fires a change event, which is what
              // a person does after removing a chip by mistake.
              event.target.value = "";
              void addFiles(chosen, undefined, pickingFor.current, { way: "picker" });
              pickingFor.current = undefined;
            }}
          />
          <button
            type="button"
            className="cc-icon-btn"
            aria-label={t("composer.attach")}
            title={t("composer.attach")}
            data-attachment-open="true"
            onClick={() => {
              pickingFor.current = undefined;
              attachmentInput.current?.click();
            }}
          >
            <LineIcon name="paperclip">
              <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
            </LineIcon>
          </button>
          {touched && <CameraButton onTaken={(photos) => void addFiles(photos, undefined, undefined, { way: "camera" })} />}
          <div className="cc-composer-field">
            <ComposerMirror draft={draft} mirror={mirror} />
            <textarea
              ref={composerInput}
              value={draft}
              aria-label={t("composer.input")}
              // The typed placeholder, and the plain one as soon as there is nothing to type — which
              // is also what a reduced-motion user sees, unchanged.
              placeholder={placeholder === "" ? t("composer.placeholder") : placeholder}
              rows={1}
              data-composer="true"
              {...(tooLong ? { "aria-invalid": true, "aria-describedby": "cc-composer-too-long" } : {})}
              // The picker is a listbox this field controls, so focus stays where the person is typing.
              {...(references === undefined ? {} : { role: "combobox", "aria-autocomplete": "list" as const, "aria-expanded": references.open, "aria-controls": COMPOSER_LISTBOX_ID })}
              {...(references?.open === true && references.suggestions.length > 0
                ? { "aria-activedescendant": composerOptionId(references.activeIndex) }
                : {})}
              onChange={(event) => {
                setChoosePhoto(false);
                setDraft(event.target.value);
                references?.track(event.currentTarget);
              }}
              onSelect={(event) => references?.track(event.currentTarget)}
              onBlur={references?.leave}
              onCompositionStart={() => references?.setComposing(true)}
              onCompositionEnd={(event) => {
                references?.setComposing(false);
                references?.track(event.currentTarget);
              }}
              onKeyDown={(event) => {
                if (references?.onKeyDown(event) === true) return;
                // An input method still composing a word takes its own Enter to finish it; that is not a send.
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  onSubmit();
                }
              }}
            />
          </div>
          <button
            type="button"
            className="cc-icon-btn"
            aria-label={t("composer.voice")}
            title={t("composer.voice")}
            data-voice-open="true"
            disabled={voiceOpening}
            onClick={onOpenVoice}
          >
            <LineIcon name="microphone">
              <path d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
              <path d="M12 19v3" />
            </LineIcon>
          </button>
          {busy ? (
            <button
              type="button"
              className="cc-icon-btn"
              aria-label={t("composer.stop")}
              title={t("composer.stop")}
              data-stop="true"
              onClick={onStop}
            >
              <LineIcon name="stop">
                <rect x="6" y="6" width="12" height="12" rx="2" />
              </LineIcon>
            </button>
          ) : (
            <button
              type="submit"
              className="cc-icon-btn"
              aria-label={sendLabel}
              title={sendLabel}
              disabled={(draft.trim() === "" && !carriesMessage(chips)) || tooLong || chips.some((chip) => chip.state === "checking" || chip.state === "again")}
              data-send="true"
            >
              <LineIcon name="arrow-up">
                <path d="M12 19V5" />
                <path d="m5 12 7-7 7 7" />
              </LineIcon>
            </button>
          )}
        </form>
      </div>
      {/*
        The model this conversation will continue on.

        Beside the composer because that is where the question is asked, and showing the alias rather than the
        provider and model id because that is what the person named it. The note under it is what the last press
        said — including that it applies to the next generation, which is the part a label alone would hide.
      */}
      {modelAlias !== undefined && (
        <div className="cc-model-switch" data-model-label={modelAlias}>
          <span className="cc-freshness">{t("shell.model.label").replace("{alias}", modelAlias)}</span>
          <span className="cc-freshness" data-model-note={modelNote === "" ? "shortcut" : "true"}>
            {modelNote === ""
              ? t("shell.model.switchHint").replace(
                  "{shortcut}",
                  modelSwitchShortcut(typeof navigator === "undefined" ? undefined : navigator.platform),
                )
              : modelNote}
          </span>
        </div>
      )}
      {/*
        A statusline, not a motto.

        This line used to hold a slogan and a keyboard hint, in the one place a harness reports itself: what
        the session has spent, how full its context is, how much came back from the cache, what it has cost.
        The numbers are the newest turn's, so a turn that reported nothing cannot wipe what the last real
        one said.
      */}
      {/* A layout that keeps the statusline folded away puts its control here, before the line it opens. */}
      <div data-stage-slot="status" style={{ display: "contents" }} />
      <div className="cc-hint" data-statusline={error === undefined ? "true" : "false"}>
        {error === undefined ? (
          statuslineParts({
            ...(activeModel === undefined || activeModel === null ? {} : { model: activeModel }),
            // A model chosen outside the pool leaves the alias behind, and then only the id says what runs.
            modelNamedElsewhere:
              modelAlias !== undefined && aliasModel?.provider === activeModel?.provider && aliasModel?.modelId === activeModel?.id,
            metrics: latestTurnMetrics(messages),
          }, t).map((part) => (
            <span key={part} className="cc-statusline-part">
              {part}
            </span>
          ))
        ) : (
          <span role="alert" data-send-error="true">{error}</span>
        )}
      </div>
    </div>
    </>
  );
}
