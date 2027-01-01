import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactElement } from "react";

import { randomUuid, PHOTO_LEVELS, type PhotoEdits } from "@clarkcant/contracts";

import { desktopDialogLabels, DesktopFileError } from "./artifact-messages.ts";
import type { AttachmentChip } from "./attachments.ts";
import { saveForPerson } from "./download.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import { LocalPhotoJob } from "./local-photo-job.ts";
import { MAX_REMOVAL_PIXELS, removalFitsHistory, validRemoval, type PhotoRevision, type RemovalInput } from "./local-photo-removal.ts";
import {
  adjustPhoto, cropPhoto, editedPhotoName, exportPhoto, openPicture, previewPhoto, sameArea, shownPart,
  type LocalPhoto, type PhotoAdjustment, type PhotoRegion,
} from "./local-photo.ts";
import { Modal } from "./Modal.tsx";
import { offerPhotoEdits } from "./photo-commands.ts";
import { changesPicture, editLook, lookOf, sameLook, type PhotoLook, type PhotoOutcome } from "./photo-edits.ts";
import type { PhotoCopy } from "./photo-service-copy.ts";
import { serviceRequestsIn, type ServiceRequestContext } from "./photo-service-edit.ts";
import { keepServiceResult, PhotoServiceJob, type PhotoServiceClient } from "./photo-service-job.ts";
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

/** What was asked for before the editor was open, in the same form a spoken request arrives in. */
export interface PhotoCommand {
  edits: PhotoEdits;
  /** The person's own words. Absent when Clark asked for it on their behalf. */
  text?: string;
  /** Told what became of it: carried out, or why not. */
  report?: (outcome: PhotoOutcome) => void;
}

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
      if (!serviceClient || !chip.attachmentId) return { photo, history };
      const { versions, outcome } = await restoreServiceEdit(serviceClient, photo, chip.attachmentId, history, signal);
      return { photo, history: { ...history, ...versions }, restored: outcome };
    };
    void open().then((result) => {
      if (!signal.aborted) setOpened(result);
    }).catch(() => {
      if (controller.signal.aborted) return;
      setFailed(true);
      command?.report?.({ done: false, said: t("photo.failed") });
    });
    return () => controller.abort();
    // The command belongs to this opening, and so does whoever waits for it.
  }, [chip, histories, serviceClient]);
  return (
    <Modal open onClose={onClose} title={t("photo.title")} width="860px">
      {failed ? <p data-photo-error role="alert">{t("photo.failed")}</p> :
        opened ? <Adjustments chip={chip} {...opened} histories={histories} command={command} onCrop={onCrop} onClose={onClose}
          voiceClient={chip.attachmentId ? voiceClient : undefined} service={chip.attachmentId ? service : undefined} /> : <p role="status">{t("photo.read")}</p>}
    </Modal>
  );
}

function Adjustments({
  chip, photo, history: opened, restored, histories, voiceClient, service, command, onCrop, onClose,
}: EditorProps & OpenedPhoto): ReactElement {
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
  const full: PhotoRegion = { x: 0, y: 0, width, height };
  const edit = history.edits[history.current]!;
  /** The part of the picture that is shown and worked on. Areas are kept in the original's own pixels. */
  const view = edit.crop ?? full;
  const visible = viewing || edit;
  const selected = mark && !sameArea(mark, view);
  const limit = !mark || !selected ? undefined : mark.width * mark.height > MAX_REMOVAL_PIXELS
    ? "photo.tooLarge" : !removalFitsHistory(history.edits, mark) ? "photo.historyFull" : undefined;
  const box = shownPart(area ?? mark ?? edit.region ?? view, view) ?? view;
  // A result brought back after other fills were made can be one layer too many. It keeps waiting instead of being lost.
  const roomToAdopt = remote.phase !== "ready" || removalFitsHistory(history.edits, remote.result.fill.region);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node) return;
    // The preview owns the selection drag. Chromium can otherwise consume the next button tap as a
    // fling stop even with touch-action: none. Keep native clicks on the controls, including keyboard clicks.
    const select = (event: TouchEvent) => {
      if (event.cancelable && event.touches.length === 1) event.preventDefault();
    };
    node.addEventListener("touchstart", select, { passive: false });
    return () => node.removeEventListener("touchstart", select);
  }, []);

  useLayoutEffect(() => {
    histories.set(chip, history);
    if (!chip.attachmentId) histories.set(chip.localImage, history);
  }, [chip, histories, history]);

  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const image = before ? previewPhoto(source, original) : previewPhoto(source, visible, visible.crop);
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
  const change = (next: PhotoLook, from = history) => {
    setBefore(false);
    setNotice("");
    const previous = from.edits[from.current]!;
    // An area that is being marked stays within what is shown.
    if (mark && !sameArea(previous.crop, next.crop)) setMark(shownPart(mark, next.crop ?? full) ?? next.crop ?? full);
    if (sameLook(previous, next)) {
      setHistory(from);
      return;
    }
    append({ ...lookOf(next), id: randomUuid(), ...(previous.fill && { fill: previous.fill }) }, from);
  };
  const versionName = (revision: number): string => revision === EARLIER_VERSION ? t("photo.service.earlier") :
    revision ? fillMessage(t("photo.revision"), { n: revision }) : t("photo.source");
  const onlyHere = () => { if (mounted.current) setNotice(t("photo.service.onlyHere")); };
  /** Steps through the versions. Leaving a service's result behind says so, because its charge stays. */
  const go = (by: -1 | 1): string => {
    slide.current = undefined;
    setBefore(false);
    const next = history.current + by;
    const to = history.edits[next]!;
    if (mark) setMark(shownPart(mark, to.crop ?? full) ?? to.crop ?? full);
    const here = new Set(serviceRequestsIn(edit));
    const there = new Set(serviceRequestsIn(to));
    const left = [...here].filter((id) => !there.has(id));
    // The node remembers which results are in use, so a reload shows the same picture this does.
    for (const id of left) void service?.client.decideImageEdit(id, "open").catch(() => undefined);
    for (const id of there) if (service && !here.has(id)) keepServiceResult(service.client, id, onlyHere);
    setHistory({ ...history, current: next });
    const said = left.length ? t("photo.service.undone") : "";
    setNotice(said);
    return said;
  };
  /**
   * What one sentence asks for, however it was given: spoken, typed in the composer, through Clark or pressed. It acts on
   * the version on screen now, as one step to undo, and what it can do at once it does, even when a removal still needs
   * an area or a service that is not there.
   */
  const perform = (edits: PhotoEdits, text?: string): PhotoOutcome => {
    const refused = (said: string): PhotoOutcome => ({ done: false, said });
    if (saving) return refused(t("photo.saving"));
    const [first] = edits;
    if (!first || first.kind === "clarify") return refused(t("photo.voiceClarify"));
    setComparing(false);
    switch (first.kind) {
      case "undo":
        if (!history.current) return refused(t("photo.voiceNoUndo"));
        return { done: true, said: go(-1) || t("photo.voiceUndone") };
      case "redo":
        if (history.current + 1 >= history.edits.length) return refused(t("photo.voiceNoRedo"));
        go(1);
        return { done: true, said: t("photo.voiceRedone") };
      case "before":
      case "after":
        setBefore(first.kind === "before");
        return { done: true, said: t(first.kind === "before" ? "photo.source" : "photo.after") };
      default:
    }
    const { look, said } = editLook(edit, edits.filter(changesPicture), full, t, mark ?? edit.region);
    if (said) change(look);
    if (!edits.some(({ kind }) => kind === "select-removal")) return { done: true, said };
    const then = (next: string) => [said, next].filter(Boolean).join(" ");
    if (!idle) return { done: said !== "", said: then(t("photo.removalBusy")) };
    setBefore(false);
    setAsked(text);
    const shown = look.crop ?? full;
    setMark((look.region && shownPart(look.region, shown)) ?? shown);
    return { done: true, said: then(t("photo.markObject")) };
  };
  // Only this client owns the pixels. The node can suggest changes, never save or send.
  const voice = usePhotoVoice(voiceClient, (edits) => perform(edits).said);
  // What is asked for through Clark lands on the photo that is open, exactly as a press here would.
  const asClarkAsks = useRef(perform);
  useLayoutEffect(() => { asClarkAsks.current = perform; });
  useEffect(() => offerPhotoEdits((edits) => {
    voice.stop();
    const outcome = asClarkAsks.current(edits);
    setNotice(outcome.said);
    return outcome;
  }), []);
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
    const outcome = perform(command.edits, command.text);
    setNotice(outcome.said);
    command.report?.(outcome);
    // The command was given once, for the version this editor opened with.
  }, []);
  const send = (
    input: RemovalInput, provider: string | undefined, how: Pick<ServiceRequestContext, "text" | "retryOf" | "copy" | "part">,
  ) => {
    if (!service || !chip.attachmentId || provider === undefined) return;
    const { client, conversationId } = service;
    if (history.service.start(client, history.edits, input, { photo, attachmentId: chip.attachmentId, conversationId, provider, ...how })) {
      setMark(undefined);
    }
  };
  const onScreen = useRef({ edit, mark });
  useLayoutEffect(() => { onScreen.current = { edit, mark }; });
  /** Saving the person's agreement takes a moment. What they agreed to is sent only when it is still what they see. */
  const sendCopy = (copy: PhotoCopy, region: PhotoRegion) => {
    if (onScreen.current.edit !== copy.edit || !sameArea(onScreen.current.mark, region)) {
      setNotice(t("photo.service.changed"));
      return;
    }
    send({ originalSha256: history.sha256, revision: history.current, edit: copy.edit, region }, offered.setup?.offer.id, { text: asked, copy });
  };
  const settle = (decision: "adopted" | "discarded") => {
    setComparing(false);
    if (service && remote.phase !== "idle") history.service.settle(service.client, decision, onlyHere);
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
    const { region: _before, ...look } = lookOf(edit);
    change(sameArea(region, view) ? look : { ...look, region });
  };
  const point = (event: PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: view.x + Math.max(0, Math.min(view.width - 1, Math.floor((event.clientX - rect.left) * view.width / rect.width))),
      y: view.y + Math.max(0, Math.min(view.height - 1, Math.floor((event.clientY - rect.top) * view.height / rect.height))),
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
      const copy = await exportPhoto(adjustPhoto(source, edit, edit.crop));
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
    const region = edit.region && shownPart(edit.region, view);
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
          <bdi>{chip.filename}</bdi><span data-photo-size>{view.width} × {view.height}</span>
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
                left: `${(box.x - view.x) / view.width * 100}%`, top: `${(box.y - view.y) / view.height * 100}%`,
                width: `${box.width / view.width * 100}%`, height: `${box.height / view.height * 100}%`,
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
              setMark((edit.region && shownPart(edit.region, view)) ?? view);
            }}>{t("photo.remove")}</button>
          )}
          {mark && (
            <>
              <p>{t(chip.attachmentId ? "photo.removalScope" : "photo.draftRemovalScope")}</p>
              {limit && <p role="status">{t(limit)}</p>}
              <div className="cc-photo-actions">
                <button type="button" className="cc-action" data-photo-run disabled={before || !!limit || !selected || !validRemoval(source, mark)}
                  onClick={() => {
                    if (history.job.start(photo, history.edits, {
                      originalSha256: history.sha256, revision: history.current, edit, region: mark,
                    })) setMark(undefined);
                  }}>{t("photo.fill")}</button>
                <button type="button" className="cc-action" data-photo-cancel-mark onClick={() => setMark(undefined)}>
                  {t("photo.cancelMark")}
                </button>
              </div>
              {service && (
                <PhotoServiceOffer client={service.client} service={offered} filename={chip.filename} version={versionName(history.current)}
                  photo={photo} edit={edit} mark={mark} blocked={before || !!limit || !selected || !validRemoval(source, mark)}
                  onOpenSettings={() => { onClose(); service.onOpenSettings(); }}
                  onSend={(copy) => sendCopy(copy, mark)} />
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
                  text: view.instruction.text, part: view.part, ...(view.state === "ready" ? {} : { retryOf: view.requestId }),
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
          {PHOTO_LEVELS.map((field) => (
            <label key={field}>
              <span className="cc-photo-meta">{t(`photo.${field}`)}<output>{edit[field] ?? 0}</output></span>
              <input
                type="range" min={-100} max={100} value={edit[field] ?? 0} aria-label={t(`photo.${field}`)}
                {...{ [`data-photo-${field}`]: true }}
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
            <button type="button" className="cc-action" data-photo-full onClick={() => choose(view)}>{t("photo.full")}</button>
          </div>
          <div className="cc-photo-area">
            {(["x", "y", "width", "height"] as const).map((field) => {
              // Counted from the corner of what is shown, which is the original's own corner until the picture is cut.
              const shown = { ...box, x: box.x - view.x, y: box.y - view.y };
              const min = field === "x" || field === "y" ? 0 : 1;
              const max = { x: view.width - 1, y: view.height - 1, width: view.width - shown.x, height: view.height - shown.y }[field];
              return (
                <label key={field}>
                  {t(`photo.${field}`)}
                  <input
                    type="number" data-photo-region={field} min={min} max={max} key={shown[field]}
                    defaultValue={shown[field]}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
                    }}
                    onBlur={(event) => {
                      const value = event.target.valueAsNumber;
                      if (!Number.isInteger(value) || value < min || value > max || value === shown[field]) {
                        event.target.value = String(shown[field]);
                        return;
                      }
                      const next = { ...shown, [field]: value };
                      choose({
                        x: view.x + next.x, y: view.y + next.y,
                        width: Math.min(next.width, view.width - next.x), height: Math.min(next.height, view.height - next.y),
                      });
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
          <button type="button" className="cc-action" data-photo-square disabled={!edit.crop && width === height}
            onClick={() => setNotice(perform([{ kind: "crop", shape: edit.crop ? "whole" : "square" }]).said)}>
            {t(edit.crop ? "photo.uncrop" : "photo.square")}
          </button>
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
