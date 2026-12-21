import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactElement } from "react";

import { desktopDialogLabels, DesktopFileError } from "./artifact-messages.ts";
import type { AttachmentChip } from "./attachments.ts";
import { saveForPerson } from "./download.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import { LocalPhotoJob } from "./local-photo-job.ts";
import { MAX_REMOVAL_PIXELS, removalFitsHistory, validRemoval, type PhotoRevision } from "./local-photo-removal.ts";
import {
  adjustPhoto, editedPhotoName, exportPhoto, previewPhoto, readLocalPhoto,
  type LocalPhoto, type PhotoAdjustment, type PhotoRegion,
} from "./local-photo.ts";
import { Modal } from "./Modal.tsx";
import { usePhotoVoice, type PhotoVoiceClient } from "./use-photo-voice.ts";

type ReadyPhoto = AttachmentChip & { localImage: Blob; attachmentId: string };
export type LocalPhotoDraft = { id: string; filename: string; localImage: Blob; attachmentId?: never };
export function canEditPhoto(chip: AttachmentChip): chip is ReadyPhoto {
  return chip.state === "ready" && chip.mime === "image/png" && !!chip.localImage && !!chip.attachmentId;
}

const original: PhotoAdjustment = { brightness: 0, contrast: 0 };
export interface PhotoHistory {
  sha256: string;
  edits: PhotoRevision[];
  current: number;
  job: LocalPhotoJob;
}

interface EditorProps {
  chip: ReadyPhoto | LocalPhotoDraft;
  voiceClient: PhotoVoiceClient | undefined;
  histories: WeakMap<AttachmentChip | LocalPhotoDraft, PhotoHistory>;
  onClose: () => void;
}

/** A preview belongs to the picked bytes, never to whichever file is first when decoding finishes. */
export function LocalPhotoEditor(props: EditorProps): ReactElement {
  return <PhotoDialog key={props.chip.id} {...props} />;
}

function PhotoDialog({ chip, histories, onClose, voiceClient }: EditorProps): ReactElement {
  const t = useT();
  const [photo, setPhoto] = useState<LocalPhoto>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void readLocalPhoto(chip.localImage, controller.signal).then((result) => {
      if (!controller.signal.aborted) setPhoto(result);
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [chip]);
  return (
    <Modal open onClose={onClose} title={t("photo.title")} width="860px">
      {failed ? <p data-photo-error role="alert">{t("photo.failed")}</p> :
        photo ? <Adjustments chip={chip} photo={photo} histories={histories} voiceClient={chip.attachmentId ? voiceClient : undefined} /> : <p role="status">{t("photo.read")}</p>}
    </Modal>
  );
}

function Adjustments({ chip, photo, histories, voiceClient }: Omit<EditorProps, "onClose"> & { photo: LocalPhoto }): ReactElement {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [history, setHistory] = useState<PhotoHistory>(() => {
    const prior = histories.get(chip);
    return prior?.sha256 === photo.sha256 ? prior : {
      sha256: photo.sha256, edits: [{ ...original, id: photo.sha256 }], current: 0, job: new LocalPhotoJob(),
    };
  });
  const job = useSyncExternalStore(history.job.subscribe, history.job.read);
  const [mark, setMark] = useState<PhotoRegion>();
  const [comparing, setComparing] = useState(false);
  const candidate = job.phase === "ready" ? job.result : undefined;
  const viewing = comparing && candidate;
  const [before, setBefore] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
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

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => { histories.set(chip, history); }, [chip, histories, history]);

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
  const go = (by: number) => {
    slide.current = undefined;
    setBefore(false);
    setNotice("");
    setHistory({ ...history, current: history.current + by });
  };
  // Only this client owns the pixels. The node can suggest one change, never save or send.
  const voice = usePhotoVoice(voiceClient, (intent) => {
    switch (intent.kind) {
      case "select-removal": {
        if (!chip.attachmentId || history.job.read().phase !== "idle") return t("photo.removalBusy");
        if (intent.brighten) change({ ...edit, brightness: Math.min(100, edit.brightness + 10) });
        setBefore(false);
        setMark(edit.region ?? full);
        return t("photo.markObject");
      }
      case "adjust": {
        const { field, delta } = intent;
        const value = Math.max(-100, Math.min(100, edit[field] + delta));
        change({ ...edit, [field]: value });
        return `${t(`photo.${field}`)} ${value}`;
      }
      case "undo":
        if (!history.current) return t("photo.voiceNoUndo");
        go(-1);
        return t("photo.voiceUndone");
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
  });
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
      const png = await exportPhoto(adjustPhoto(source, edit));
      if (!mounted.current) return;
      const result = await saveForPerson(png, editedPhotoName(chip.filename), {
        mimeType: "image/png", labels: desktopDialogLabels(t), createOnly: true,
      });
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
          <span>{viewing ? t("photo.result") : before || !history.current ? t("photo.source") : fillMessage(t("photo.revision"), { n: history.current })}</span>
          <button type="button" className="cc-action" data-photo-compare disabled={!!viewing} aria-pressed={before} onClick={() => { voice.stop(); setBefore(!before); }}>
            {t(before ? "photo.after" : "photo.before")}
          </button>
        </div>
        {chip.attachmentId && (
          <fieldset className="cc-photo-tools" data-photo-job={job.phase} disabled={saving || !!area}
            onClickCapture={voice.stop}>
            {job.phase === "idle" && !mark && (
              <button type="button" className="cc-action" data-photo-remove onClick={() => {
                setBefore(false);
                setMark(edit.region ?? full);
              }}>{t("photo.remove")}</button>
            )}
            {mark && (
              <>
                <p>{t("photo.removalScope")}</p>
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
              </>
            )}
            {job.phase === "working" && <>
              <p role="status">{t("photo.removing")}</p>
              <button type="button" className="cc-action" data-photo-stop onClick={() => history.job.discard()}>{t("photo.stopFill")}</button>
            </>}
            {candidate && (
              <div className="cc-photo-tools" data-photo-result={candidate.id} data-photo-input={candidate.fill.edit.id}
                data-photo-input-sha={candidate.fill.inputSha256} data-photo-output-sha={candidate.fill.outputSha256}>
                <p role="status">{fillMessage(t(candidate.fill.edit.id === edit.id ? "photo.ready" : "photo.late"), {
                  version: candidate.fill.revision ? fillMessage(t("photo.revision"), { n: candidate.fill.revision }) : t("photo.source"),
                })}</p>
                <button type="button" className="cc-action" data-photo-view-result aria-pressed={comparing}
                  onClick={() => { setBefore(false); setComparing(!comparing); }}>
                  {t(comparing ? "photo.showCurrent" : "photo.showResult")}
                </button>
                <div className="cc-photo-actions">
                  <button type="button" className="cc-action" data-photo-adopt onClick={() => {
                    append(candidate);
                    setComparing(false);
                    history.job.discard();
                  }}>{t("photo.adopt")}</button>
                  <button type="button" className="cc-action" data-photo-discard onClick={() => {
                    setComparing(false);
                    history.job.discard();
                  }}>{t("photo.discard")}</button>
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
        )}
      </div>
      <div className="cc-photo-tools">
        {voiceClient && (
          <>
            <button type="button" className="cc-action" data-photo-voice disabled={saving || !!area || !!viewing}
              aria-pressed={voice.phase !== "idle"} onClick={() => void voice.toggle()}>
              {t(voice.phase === "idle" ? "photo.voice" : "photo.voiceStop")}
            </button>
            <p role="status" data-photo-voice-notice>
              {voice.phase === "opening" ? t("photo.voiceOpening") : voice.phase === "listening" ?
                t("photo.voiceListening") : voice.message || t("photo.voiceHint")}
            </p>
          </>
        )}
        <fieldset className="cc-photo-tools" disabled={saving || !!viewing} onInputCapture={voice.stop}
          onPointerDownCapture={voice.stop} onClickCapture={voice.stop}>
          {(["brightness", "contrast"] as const).map((field) => (
            <label key={field}>
              <span className="cc-photo-meta">{t(`photo.${field}`)}<output>{edit[field]}</output></span>
              <input
                type="range" min={-100} max={100} value={edit[field]} aria-label={t(`photo.${field}`)}
                {...(field === "brightness" ? { "data-photo-brightness": true } : { "data-photo-contrast": true })}
                onPointerDown={() => { slide.current = history; }}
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
