import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactElement } from "react";

import type { PhotoEditIntent } from "@clarkcant/contracts";

import { desktopDialogLabels, DesktopFileError } from "./artifact-messages.ts";
import type { AttachmentChip } from "./attachments.ts";
import { saveForPerson } from "./download.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import { LocalPhotoJob } from "./local-photo-job.ts";
import { MAX_REMOVAL_PIXELS, removalFitsHistory, validRemoval, type PhotoRevision, type RemovalInput } from "./local-photo-removal.ts";
import {
  adjustPhoto, cropPhoto, editedPhotoName, exportPhoto, openPicture, previewPhoto,
  type LocalPhoto, type PhotoAdjustment, type PhotoRegion,
} from "./local-photo.ts";
import { Modal } from "./Modal.tsx";
import { serviceRequestsIn } from "./photo-service-edit.ts";
import { PhotoServiceJob, type PhotoServiceClient } from "./photo-service-job.ts";
import { EARLIER_VERSION, restoreServiceEdit } from "./photo-service-restore.ts";
import { PhotoServiceOffer, PhotoServiceStatus, ServiceCharge, usePhotoServiceSetup } from "./PhotoServicePanel.tsx";
import type { AddedFile } from "./use-attachment-composer.ts";
import { usePhotoVoice, type PhotoVoiceClient } from "./use-photo-voice.ts";

type ReadyPhoto = AttachmentChip & { localImage: Blob; attachmentId: string };
export type LocalPhotoDraft = { id: string; filename: string; localImage: Blob; attachmentId?: never };
/** The kinds of picture the editor reads. */
export const opensAsPhoto = (mime: string): boolean => mime === "image/png" || mime === "image/jpeg" || mime === "image/webp";

export function canEditPhoto(chip: AttachmentChip): chip is ReadyPhoto {
  return chip.state === "ready" && opensAsPhoto(chip.mime) && !!chip.localImage && !!chip.attachmentId;
}

/** A photo or a screenshot the editor opens, stored on the node or still waiting in this browser. */
export function canOpenPhoto(chip: AttachmentChip): chip is ReadyPhoto | (AttachmentChip & LocalPhotoDraft) {
  if (!chip.localImage || !opensAsPhoto(chip.mime)) return false;
  return chip.state === "local" ? chip.attachmentId === undefined : chip.state === "ready" && !!chip.attachmentId;
}

const original: PhotoAdjustment = { brightness: 0, contrast: 0 };
export interface PhotoHistory {
  sha256: string;
  edits: PhotoRevision[];
  current: number;
  job: LocalPhotoJob;
  /** The one edit an image service is making of this photo. Outlives the dialog, as the versions do. */
  service: PhotoServiceJob;
}
/** By the photo, and for one the node does not have yet also by its bytes, which are the same once it does. */
export type PhotoHistories = WeakMap<object, PhotoHistory>;

/** What the editor needs to send a version of an attached photo to the node's image service. */
export interface PhotoServiceAccess {
  client: PhotoServiceClient;
  conversationId: string;
  onOpenSettings: () => void;
}

/** One edit asked for before the editor was open, in the same form a spoken one arrives in. */
export interface PhotoCommand { intent: PhotoEditIntent; text: string }

interface EditorProps {
  chip: ReadyPhoto | LocalPhotoDraft;
  voiceClient: PhotoVoiceClient | undefined;
  histories: PhotoHistories;
  service?: PhotoServiceAccess | undefined;
  command?: PhotoCommand | undefined;
  /** Puts a part of the photo with the message as a file of its own, and says what became of it. Absent where there is no message. */
  onCrop?: ((picture: File) => Promise<AddedFile | undefined>) | undefined;
  onClose: () => void;
}

/** A preview belongs to the picked bytes, never to whichever file is first when decoding finishes. */
export function LocalPhotoEditor(props: EditorProps): ReactElement {
  return <PhotoDialog key={props.chip.id} {...props} />;
}

interface OpenedPhoto { photo: LocalPhoto; history: PhotoHistory; restored?: "restored" | "failed" | undefined }

function PhotoDialog({ chip, histories, onClose, voiceClient, service, command, onCrop }: EditorProps): ReactElement {
  const t = useT();
  const [opened, setOpened] = useState<OpenedPhoto>();
  const [failed, setFailed] = useState(false);
  const serviceClient = chip.attachmentId ? service?.client : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const open = async (): Promise<OpenedPhoto> => {
      const photo = await openPicture(chip.localImage, signal);
      const prior = histories.get(chip) ?? histories.get(chip.localImage);
      const history = prior?.sha256 === photo.sha256 ? prior : {
        sha256: photo.sha256, edits: [{ ...original, id: photo.sha256 }], current: 0, job: new LocalPhotoJob(), service: new PhotoServiceJob(),
      };
      // A service is sent the file's own pixels, which are not here for a picture the browser read.
      if (!serviceClient || !chip.attachmentId || photo.converted) return { photo, history };
      const { versions, outcome } = await restoreServiceEdit(serviceClient, photo, chip.attachmentId, history, signal);
      return { photo, history: { ...history, ...versions }, restored: outcome };
    };
    void open().then((result) => {
      if (!signal.aborted) setOpened(result);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [chip, histories, serviceClient]);
  return (
    <Modal open onClose={onClose} title={t("photo.title")} width="860px">
      {failed ? <p data-photo-error role="alert">{t(globalThis.isSecureContext === false ? "photo.insecure" : "photo.failed")}</p> :
        opened ? <Adjustments chip={chip} {...opened} histories={histories} command={command} onCrop={onCrop} onClose={onClose}
          voiceClient={chip.attachmentId ? voiceClient : undefined} service={chip.attachmentId && !opened.photo.converted ? service : undefined}
          copyFirst={!!chip.attachmentId && !!service && opened.photo.converted === true} /> : <p role="status">{t("photo.read")}</p>}
    </Modal>
  );
}

function Adjustments({
  chip, photo, history: opened, restored, histories, voiceClient, service, copyFirst, command, onCrop, onClose,
}: EditorProps & OpenedPhoto & {
  /** An image service would take a copy of this picture, not the picture itself. */
  copyFirst: boolean;
}): ReactElement {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [history, setHistory] = useState<PhotoHistory>(opened);
  const job = useSyncExternalStore(history.job.subscribe, history.job.read);
  const remote = useSyncExternalStore(history.service.subscribe, history.service.read);
  const idle = job.phase === "idle" && remote.phase === "idle";
  const [mark, setMark] = useState<PhotoRegion>();
  /** The words that asked for the marked removal, kept with its request. */
  const [asked, setAsked] = useState<string>();
  const offered = usePhotoServiceSetup(service?.client, mark !== undefined || remote.phase !== "idle");
  const [comparing, setComparing] = useState(false);
  const candidate = remote.phase === "ready" ? remote.result : job.phase === "ready" ? job.result : undefined;
  const viewing = comparing && candidate;
  const [before, setBefore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState(restored ? t(restored === "restored" ? "photo.service.restored" : "photo.service.notRestored") : "");
  const [area, setArea] = useState<PhotoRegion>();
  const drag = useRef<{ x: number; y: number; pointer: number } | undefined>(undefined);
  const slide = useRef<PhotoHistory | undefined>(undefined);
  const mounted = useRef(false);
  const { source } = photo;
  const { width, height } = source;
  const full = { x: 0, y: 0, width, height };
  const edit = history.edits[history.current]!;
  const visible = viewing || edit;
  const selected = mark && (mark.width !== width || mark.height !== height);
  const limit = !mark || !selected ? undefined : mark.width * mark.height > MAX_REMOVAL_PIXELS
    ? "photo.tooLarge" : !removalFitsHistory(history.edits, mark) ? "photo.historyFull" : undefined;
  const box = area ?? mark ?? edit.region ?? full;
  // A result brought back after other fills were made can be one layer too many. It keeps waiting instead of being lost.
  const roomToAdopt = remote.phase !== "ready" || removalFitsHistory(history.edits, remote.result.fill.region);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => {
    histories.set(chip, history);
    if (!chip.attachmentId) histories.set(chip.localImage, history);
  }, [chip, histories, history]);

  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const image = previewPhoto(source, before ? original : visible);
    if (node.width !== image.width || node.height !== image.height) {
      node.width = image.width;
      node.height = image.height;
    }
    node.getContext("2d")?.putImageData(image, 0, 0);
  }, [source, visible, before]);

  const append = (next: PhotoRevision, from = history) => {
    const edits = [...from.edits.slice(0, from.current + 1), next];
    setHistory({ ...from, current: edits.length - 1, edits });
    setBefore(false);
    setNotice("");
  };
  const change = (next: PhotoAdjustment, from = history) => {
    setBefore(false);
    setNotice("");
    const previous = from.edits[from.current];
    if (previous && previous.brightness === next.brightness && previous.contrast === next.contrast &&
      JSON.stringify(previous.region) === JSON.stringify(next.region)) {
      setHistory(from);
      return;
    }
    append({ ...next, id: crypto.randomUUID(), ...(previous?.fill && { fill: previous.fill }) }, from);
  };
  const versionName = (revision: number): string => revision === EARLIER_VERSION ? t("photo.service.earlier") :
    revision ? fillMessage(t("photo.revision"), { n: revision }) : t("photo.source");
  /** Steps through the versions. Leaving a service's result behind says so, because its charge stays. */
  const go = (by: -1 | 1): string => {
    slide.current = undefined;
    setBefore(false);
    const next = history.current + by;
    const here = new Set(serviceRequestsIn(edit));
    const there = new Set(serviceRequestsIn(history.edits[next]!));
    const left = [...here].filter((id) => !there.has(id));
    // The node remembers which results are in use, so a reload shows the same picture this does.
    for (const id of left) void service?.client.decideImageEdit(id, "open").catch(() => undefined);
    for (const id of there) if (!here.has(id)) void service?.client.decideImageEdit(id, "adopted").catch(() => undefined);
    setHistory({ ...history, current: next });
    const said = left.length ? t("photo.service.undone") : "";
    setNotice(said);
    return said;
  };
  /**
   * One edit, however it was asked for: spoken, typed in the composer or pressed. It acts on the version on screen now,
   * and what it can do at once it does, even when a removal still needs an area or a service that is not there.
   */
  const perform = (intent: PhotoEditIntent, text?: string): string => {
    switch (intent.kind) {
      case "select-removal": {
        const brightness = Math.min(100, edit.brightness + 10);
        if (intent.brighten) change({ ...edit, brightness });
        const done = intent.brighten ? `${t("photo.brightness")} ${brightness}. ` : "";
        if (!idle) return done + t("photo.removalBusy");
        setBefore(false);
        setAsked(text);
        setMark(edit.region ?? full);
        return done + t("photo.markObject");
      }
      case "adjust": {
        const { field, delta } = intent;
        const value = Math.max(-100, Math.min(100, edit[field] + delta));
        change({ ...edit, [field]: value });
        return `${t(`photo.${field}`)} ${value}`;
      }
      case "undo":
        if (!history.current) return t("photo.voiceNoUndo");
        return go(-1) || t("photo.voiceUndone");
      case "redo":
        if (history.current + 1 >= history.edits.length) return t("photo.voiceNoRedo");
        go(1);
        return t("photo.voiceRedone");
      case "before":
      case "after":
        setBefore(intent.kind === "before");
        return t(intent.kind === "before" ? "photo.source" : "photo.after");
      case "clarify":
        return t("photo.voiceClarify");
    }
  };
  // Only this client owns the pixels. The node can suggest one change, never save or send.
  const voice = usePhotoVoice(voiceClient, (intent) => perform(intent));
  const spoken = useRef<HTMLParagraphElement | null>(null);
  /**
   * Closes the microphone as a press begins. Its line keeps its height until the press is over: a line more or less there
   * moves everything below it, and the button pressed would no longer be under the pointer when it is let go.
   */
  const press = () => {
    const line = spoken.current;
    if (line) {
      line.style.height = `${line.getBoundingClientRect().height}px`;
      const over = new AbortController();
      const letGo = () => {
        over.abort();
        // After the click that this press ends in.
        window.setTimeout(() => { line.style.height = ""; });
      };
      window.addEventListener("pointerup", letGo, { signal: over.signal });
      window.addEventListener("pointercancel", letGo, { signal: over.signal });
    }
    voice.stop();
  };
  const commanded = useRef(false);
  useEffect(() => {
    if (!command || commanded.current) return;
    commanded.current = true;
    setNotice(perform(command.intent, command.text));
    // The command was given once, for the version this editor opened with.
  }, []);
  const send = (input: RemovalInput, provider: string | undefined, again?: { text?: string | undefined; retryOf?: string }) => {
    if (!service || !chip.attachmentId || provider === undefined) return;
    const { client, conversationId } = service;
    if (history.service.start(client, history.edits, input, {
      photo, attachmentId: chip.attachmentId, conversationId, provider, text: again ? again.text : asked, retryOf: again?.retryOf,
    })) setMark(undefined);
  };
  const settle = (decision: "adopted" | "discarded") => {
    setComparing(false);
    if (service && remote.phase !== "idle") history.service.settle(service.client, decision);
    else history.job.discard();
  };
  // A panel that ends takes the pressed button with it. Focus stays among the photo's tools instead of leaving the dialog.
  const tools = useRef<HTMLFieldSetElement>(null);
  const pressed = useRef<Element | undefined>(undefined);
  useLayoutEffect(() => {
    if (pressed.current && !pressed.current.isConnected && document.activeElement === document.body) tools.current?.focus();
  }, [job.phase, remote.phase, mark, offered.setup]);
  const choose = (region: PhotoRegion) => {
    voice.stop();
    if (mark) {
      setMark(region);
      return;
    }
    const { brightness, contrast } = edit;
    change(region.width === width && region.height === height
      ? { brightness, contrast } : { brightness, contrast, region });
  };
  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(width - 1, Math.floor((event.clientX - rect.left) * width / rect.width))),
      y: Math.max(0, Math.min(height - 1, Math.floor((event.clientY - rect.top) * height / rect.height))),
    };
  };
  const rectangle = (event: PointerEvent<HTMLCanvasElement>): PhotoRegion | undefined => {
    const start = drag.current;
    if (!start || start.pointer !== event.pointerId) return undefined;
    const end = point(event);
    return {
      x: Math.min(start.x, end.x), y: Math.min(start.y, end.y),
      width: 1 + Math.abs(end.x - start.x), height: 1 + Math.abs(end.y - start.y),
    };
  };

  const save = async () => {
    if (saving || viewing) return;
    voice.stop();
    setSaving(true);
    setNotice("");
    try {
      const copy = await exportPhoto(adjustPhoto(source, edit));
      if (!mounted.current) return;
      const result = await saveForPerson(copy, editedPhotoName(chip.filename, "edited", copy.type), {
        mimeType: copy.type, labels: desktopDialogLabels(t), createOnly: true,
      });
      // The person has the file now, so its service results no longer wait to be finished.
      if (result.outcome !== "cancelled") {
        for (const id of serviceRequestsIn(edit)) void service?.client.decideImageEdit(id, "exported").catch(() => undefined);
      }
      if (mounted.current) setNotice(fillMessage(t(`photo.${result.outcome}`), { name: result.name }));
    } catch (error) {
      if (!mounted.current) return;
      if (error instanceof DesktopFileError && error.errorCode === "EEXIST") setNotice(t("photo.exists"));
      else if (error instanceof DesktopFileError && error.code === "CREATE_ONLY_UNSUPPORTED") setNotice(t("photo.upgrade"));
      else setNotice(t("photo.saveFailed"));
    } finally {
      if (mounted.current) setSaving(false);
    }
  };
  /** The marked area as a picture of its own beside this one, which stays as it is. */
  const crop = async () => {
    const { region } = edit;
    if (!onCrop || !region || saving || viewing) return;
    voice.stop();
    setSaving(true);
    setNotice("");
    try {
      const part = await exportPhoto(cropPhoto(source, edit, region));
      const name = editedPhotoName(chip.filename, "crop", part.type);
      if (!mounted.current) return;
      const became = await onCrop(new File([part], name, { type: part.type }));
      if (!mounted.current) return;
      setNotice(became?.state === "failed" ? became.reason : fillMessage(t(became?.state === "added" ? "photo.cropped" : "photo.cropFailed"), { name }));
    } catch {
      if (mounted.current) setNotice(t("photo.cropFailed"));
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <div className="cc-photo" data-photo-editor={chip.attachmentId ?? chip.id} data-photo-source={photo.sha256}
      data-photo-revision={edit.id}>
      <div className="cc-photo-stage">
        <div className="cc-photo-meta">
          <bdi>{chip.filename}</bdi><span>{width} × {height}</span>
        </div>
        <div className="cc-photo-well">
          <div className="cc-photo-image">
            <canvas
              ref={canvas} data-photo-preview role="img" aria-label={chip.filename}
              onPointerDown={(event) => {
                if (saving || before || viewing || !event.isPrimary || event.button !== 0) return;
                voice.stop();
                event.currentTarget.setPointerCapture(event.pointerId);
                drag.current = { ...point(event), pointer: event.pointerId };
              }}
              onPointerMove={(event) => { if (drag.current) setArea(rectangle(event)); }}
              onPointerUp={(event) => {
                const region = rectangle(event);
                if (!region) return;
                if (region.width > 1 || region.height > 1) choose(region);
                drag.current = undefined;
                setArea(undefined);
              }}
              onLostPointerCapture={(event) => {
                if (drag.current?.pointer === event.pointerId) {
                  drag.current = undefined;
                  setArea(undefined);
                }
              }}
            />
            {!before && !viewing && (area || (mark ? selected : edit.region)) && (
              <span className="cc-photo-selection" style={{
                left: `${box.x / width * 100}%`, top: `${box.y / height * 100}%`,
                width: `${box.width / width * 100}%`, height: `${box.height / height * 100}%`,
              }} />
            )}
          </div>
        </div>
        <div className="cc-photo-meta">
          <span>{viewing ? t("photo.result") : versionName(before ? 0 : history.current)}</span>
          <button type="button" className="cc-action" data-photo-compare disabled={!!viewing} aria-pressed={before} onClick={() => { voice.stop(); setBefore(!before); }}>
            {t(before ? "photo.after" : "photo.before")}
          </button>
        </div>
        <fieldset ref={tools} tabIndex={-1} aria-label={t("photo.remove")} className="cc-photo-tools" data-photo-job={job.phase}
          data-photo-service-job={remote.phase} disabled={saving || !!area} onClickCapture={voice.stop}
          onFocusCapture={(event) => { pressed.current = event.target; }}>
          {idle && !mark && (
            <button type="button" className="cc-action" data-photo-remove onClick={() => {
              setBefore(false);
              setAsked(undefined);
              setMark(edit.region ?? full);
            }}>{t("photo.remove")}</button>
          )}
          {mark && (
            <>
              <p>{t(chip.attachmentId ? "photo.removalScope" : "photo.draftRemovalScope")}</p>
              {limit && <p role="status">{t(limit)}</p>}
              <div className="cc-photo-actions">
                <button type="button" className="cc-action" data-photo-run disabled={before || !!limit || !validRemoval(source, mark)}
                  onClick={() => {
                    if (history.job.start(photo, history.edits, {
                      originalSha256: history.sha256, revision: history.current, edit, region: mark,
                    })) setMark(undefined);
                  }}>{t("photo.fill")}</button>
                <button type="button" className="cc-action" data-photo-cancel-mark onClick={() => setMark(undefined)}>
                  {t("photo.cancelMark")}
                </button>
              </div>
              {copyFirst && <p className="cc-photo-note" data-photo-service="copy-first">{t("photo.service.copyFirst")}</p>}
              {service && (
                <PhotoServiceOffer client={service.client} service={offered} filename={chip.filename} version={versionName(history.current)}
                  width={width} height={height} blocked={before || !!limit || !validRemoval(source, mark)}
                  onOpenSettings={() => { onClose(); service.onOpenSettings(); }}
                  onSend={() => send({ originalSha256: history.sha256, revision: history.current, edit, region: mark }, offered.setup?.offer.id)} />
              )}
            </>
          )}
          {service && remote.phase !== "idle" && remote.phase !== "ready" && (
            <PhotoServiceStatus state={remote} version={versionName(remote.input.revision)} name={offered.setup?.offer.name ?? t("photo.service.heading")}
              onStop={() => settle("discarded")} onDismiss={() => settle("discarded")}
              onCheck={() => void history.service.check(service.client, photo)}
              onMarkAgain={() => { settle("discarded"); setBefore(false); setMark(remote.input.region); }}
              onSendAgain={() => {
                if (remote.phase !== "failed" && remote.phase !== "unknown") return;
                const { view } = remote;
                // A result the service did deliver is not repeated on its own terms: it is dropped, and this is a new edit.
                if (view.state === "ready") settle("discarded");
                send(remote.input, offered.setup?.offer.id ?? view.provider.id, {
                  text: view.instruction.text, ...(view.state === "ready" ? {} : { retryOf: view.requestId }),
                });
              }} />
          )}
          {job.phase === "working" && <>
            <p role="status">{t("photo.removing")}</p>
            <button type="button" className="cc-action" data-photo-stop onClick={() => history.job.discard()}>{t("photo.stopFill")}</button>
          </>}
          {candidate && (
            <div className="cc-photo-tools" data-photo-result={candidate.id} data-photo-input={candidate.fill.edit.id}
              data-photo-input-sha={candidate.fill.inputSha256} data-photo-output-sha={candidate.fill.outputSha256}>
              {remote.phase === "ready" ? <>
                <p role="status">{fillMessage(t("photo.service.ready"), {
                  name: remote.view.provider.name, version: versionName(candidate.fill.revision),
                })}</p>
                {candidate.fill.edit.id !== edit.id && <p data-photo-service-late>
                  {fillMessage(t("photo.service.late"), { version: versionName(candidate.fill.revision) })}
                </p>}
                {candidate.fill.inputSha256 === candidate.fill.outputSha256 && <p>{t("photo.service.unchanged")}</p>}
                <ServiceCharge view={remote.view} />
                {!roomToAdopt && <p role="status">{t("photo.historyFull")}</p>}
              </> : <p role="status">{fillMessage(t(candidate.fill.edit.id === edit.id ? "photo.ready" : "photo.late"), {
                version: versionName(candidate.fill.revision),
              })}</p>}
              <button type="button" className="cc-action" data-photo-view-result aria-pressed={comparing}
                onClick={() => { setBefore(false); setComparing(!comparing); }}>
                {t(comparing ? "photo.showCurrent" : "photo.showResult")}
              </button>
              <div className="cc-photo-actions">
                <button type="button" className="cc-action" data-photo-adopt disabled={!roomToAdopt} onClick={() => {
                  append(candidate);
                  settle("adopted");
                }}>{t("photo.adopt")}</button>
                <button type="button" className="cc-action" data-photo-discard onClick={() => settle("discarded")}>{t("photo.discard")}</button>
              </div>
            </div>
          )}
          {(job.phase === "unknown" || job.phase === "unchanged") && <>
            <p role="alert">{t(job.phase === "unknown" ? "photo.unknown" : "photo.unchanged")}</p>
            <button type="button" className="cc-action" data-photo-dismiss onClick={() => history.job.discard()}>
              {t("photo.dismiss")}
            </button>
          </>}
        </fieldset>
      </div>
      <div className="cc-photo-tools">
        {voiceClient && (
          <>
            <button type="button" className="cc-action" data-photo-voice disabled={saving || !!area || !!viewing}
              aria-pressed={voice.phase !== "idle"} onClick={voice.toggle}>
              {t(voice.phase === "idle" ? "photo.voice" : "photo.voiceStop")}
            </button>
            <p ref={spoken} role="status" data-photo-voice-notice>
              {voice.phase === "opening" ? t("photo.voiceOpening") : voice.phase === "listening" ?
                t("photo.voiceListening") : voice.message || t("photo.voiceHint")}
            </p>
          </>
        )}
        <fieldset className="cc-photo-tools" disabled={saving || !!viewing} onInputCapture={voice.stop}
          onPointerDownCapture={press} onClickCapture={voice.stop}>
          {(["brightness", "contrast"] as const).map((field) => (
            <label key={field}>
              <span className="cc-photo-meta">{t(`photo.${field}`)}<output>{edit[field]}</output></span>
              <input
                type="range" min={-100} max={100} value={edit[field]} aria-label={t(`photo.${field}`)}
                {...(field === "brightness" ? { "data-photo-brightness": true } : { "data-photo-contrast": true })}
                onPointerDown={() => { slide.current = history; }}
                // A key held down is one change like a drag, not one version for every step it passes.
                onKeyDown={(event) => { if (!event.repeat) slide.current = history; }}
                onKeyUp={() => { slide.current = undefined; }}
                onLostPointerCapture={() => { slide.current = undefined; }}
                onPointerUp={() => { slide.current = undefined; }}
                onBlur={() => { slide.current = undefined; }}
                onChange={(event) => change({ ...edit, [field]: event.target.valueAsNumber }, slide.current)}
              />
            </label>
          ))}
          <div className="cc-photo-meta">
            <strong>{t(mark ? "photo.removalArea" : "photo.area")}</strong>
            <button type="button" className="cc-action" data-photo-full onClick={() => choose(full)}>{t("photo.full")}</button>
          </div>
          <div className="cc-photo-area">
            {(["x", "y", "width", "height"] as const).map((field) => {
              const min = field === "x" || field === "y" ? 0 : 1;
              const max = { x: width - 1, y: height - 1, width: width - box.x, height: height - box.y }[field];
              return (
                <label key={field}>
                  {t(`photo.${field}`)}
                  <input
                    type="number" data-photo-region={field} min={min} max={max} key={box[field]}
                    defaultValue={box[field]}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
                    }}
                    onBlur={(event) => {
                      const value = event.target.valueAsNumber;
                      if (!Number.isInteger(value) || value < min || value > max || value === box[field]) {
                        event.target.value = String(box[field]);
                        return;
                      }
                      const next = { ...box, [field]: value };
                      next.width = Math.min(next.width, width - next.x);
                      next.height = Math.min(next.height, height - next.y);
                      choose(next);
                    }}
                  />
                </label>
              );
            })}
          </div>
          <p>{t(mark ? "photo.markObject" : "photo.drag")}</p>
          {onCrop && !mark && (
            <button type="button" className="cc-action" data-photo-crop disabled={!edit.region || before || !!area} onClick={() => void crop()}>
              {t("photo.crop")}
            </button>
          )}
          <div className="cc-photo-actions">
            <button type="button" className="cc-action" data-photo-undo disabled={!history.current} onClick={() => go(-1)}>{t("photo.undo")}</button>
            <button type="button" className="cc-action" data-photo-redo disabled={history.current + 1 === history.edits.length} onClick={() => go(1)}>{t("photo.redo")}</button>
          </div>
        </fieldset>
        <button type="button" data-photo-export className="cc-action" data-emphasis="primary" disabled={!!viewing} aria-disabled={saving || !!viewing} aria-busy={saving} onClick={() => void save()}>
          {t(saving ? "photo.saving" : "photo.save")}
        </button>
        {notice && <p role="status">{notice}</p>}
      </div>
      <p className="cc-photo-note">{t(chip.attachmentId ? "photo.boundary" : "photo.draftBoundary")}</p>
    </div>
  );
}
