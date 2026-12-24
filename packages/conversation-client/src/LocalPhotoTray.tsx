import { useCallback, useEffect, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent, type ReactElement } from "react";

import { nameForPastedFile } from "./attachments.ts";
import { requestWindowMode } from "./desktop-compact.ts";
import { useT } from "./i18n/locale-context.tsx";
import { LocalPhotoEditor, type LocalPhotoDraft, type PhotoHistories } from "./LocalPhotoEditor.tsx";
import { MAX_FILE_BYTES, MAX_INPUT_BYTES } from "./local-photo-png.ts";
import { openPicture } from "./local-photo.ts";

const MAX_DRAFTS = 4;

/** What the editor opens, and how large each may be. A camera's photo is a JPEG, which the editor makes smaller itself. */
const MAX_BYTES: Partial<Record<string, number>> = { "image/png": MAX_INPUT_BYTES, "image/jpeg": MAX_FILE_BYTES, "image/webp": MAX_FILE_BYTES };

interface Drafts {
  items: LocalPhotoDraft[];
  active?: LocalPhotoDraft | undefined;
  invalid?: boolean;
  refused?: boolean;
}

/** Local files belong to this window, even while setup replaces the welcome screen.
 * They are never implicit attachments to the next typed or spoken request. */
export function useLocalPhotos() {
  const t = useT();
  const [drafts, setDrafts] = useState<Drafts>({ items: [] });
  const [histories] = useState((): PhotoHistories => new WeakMap());
  const add = useCallback(async (files: readonly File[], open = true) => {
    if (!files.length) return;
    let valid = files.length <= MAX_DRAFTS &&
      files.every((file) => file.size > 0 && file.size <= (MAX_BYTES[file.type] ?? 0));
    if (valid && !open) {
      // The editor normally validates the picture. If it cannot open, check before promising recovery.
      const { signal } = new AbortController();
      try {
        for (const file of files) await openPicture(file, signal);
      } catch {
        valid = false;
      }
    }
    const incoming = valid ? files.map((file) => ({
      id: crypto.randomUUID(), filename: file.name || nameForPastedFile(file.type, new Date()), localImage: file,
    })) : [];
    setDrafts((prior) => {
      if (!valid || incoming.length + prior.items.length > MAX_DRAFTS) {
        return { ...prior, invalid: true, refused: !open };
      }
      return { items: [...prior.items, ...incoming], active: open ? incoming[0] : undefined, refused: !open };
    });
  }, []);
  const receive = useCallback((files: File[]) => {
    if (document.querySelector(".cc-desktop-collapsed")) {
      // The editor needs the normal window. Retain the files if the compositor refuses expansion.
      void requestWindowMode({ type: "expand" }).then((answer) =>
        add(files, answer.ok && answer.mode !== "orb" && answer.mode !== "compact"));
    } else void add(files);
  }, [add]);
  const onPaste = useCallback((event: ReactClipboardEvent | ClipboardEvent) => {
    if (event.defaultPrevented || !event.clipboardData?.files.length || document.querySelector("[data-modal]")) return;
    event.preventDefault();
    receive([...event.clipboardData.files]);
  }, [receive]);
  const zone = {
    onDragOver(event: DragEvent) {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop(event: DragEvent) {
      if (event.defaultPrevented || !event.dataTransfer.types.includes("Files")) return;
      event.preventDefault();
      if (!document.querySelector("[data-modal]")) receive([...event.dataTransfer.files]);
    },
    onPaste,
  };
  const { active } = drafts;
  const closeEditor = () => {
    setDrafts((state) => ({ ...state, active: undefined }));
    // A drop or paste can open the editor without a focusable opener for Modal to restore.
    requestAnimationFrame(() => {
      if (active && document.activeElement === document.body) {
        const index = drafts.items.indexOf(active);
        document.querySelector<HTMLElement>('[data-local-edit="' + String(index) + '"]')?.focus();
      }
    });
  };
  return {
    zone, drafts, add, setDrafts,
    recovery: drafts.refused ? {
      message: t(drafts.invalid ? "shell.photos.rejected" : "shell.photos.recover"),
      dismiss: () => setDrafts((current) => current === drafts ? { ...current, refused: false } : current),
    } : undefined,
    forget(item: LocalPhotoDraft) {
      histories.get(item)?.job.discard();
      histories.delete(item);
    },
    editor: active && (
      <LocalPhotoEditor key={active.id} chip={active} histories={histories} voiceClient={undefined} onClose={closeEditor} />
    ),
  };
}

export type LocalPhotos = ReturnType<typeof useLocalPhotos>;

export function LocalPhotoTray({ photos, compact = false }: { photos: LocalPhotos; compact?: boolean }): ReactElement {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const pick = useRef<HTMLButtonElement>(null);
  const { drafts: { items, invalid }, add, setDrafts } = photos;
  const { onPaste } = photos.zone;
  // Before the first click, a keyboard paste goes to the body, outside the shell.
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (event.target === document.body) onPaste(event);
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, [onPaste]);
  const keep = (remaining: LocalPhotoDraft[]) => {
    // Hiding the editor keeps a preview running. Removing its draft releases it.
    for (const item of items) if (!remaining.includes(item)) photos.forget(item);
    setDrafts({ items: remaining });
    requestAnimationFrame(() => {
      // Removing the last item can move the picker back into the hero or hide it.
      (pick.current ?? document.querySelector<HTMLElement>("[data-local-pick], [data-composer]"))?.focus();
    });
  };
  return (
    <div className="cc-local-photos" data-local-photos={items.length} {...photos.zone}>
      <input hidden ref={input} type="file" accept={Object.keys(MAX_BYTES).join(",")} multiple
        onChange={(event) => {
          void add(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }} />
      <button ref={pick} type="button" className="cc-chip" data-local-pick disabled={items.length >= MAX_DRAFTS}
        onClick={() => input.current?.click()}>
        <span className="cc-chip-label">{t(compact ? "shell.photos.local" : "shell.photos.open")}</span>
        {!compact && !items.length && <small>{t("shell.photos.hint")}</small>}
      </button>
      {invalid && <span role="alert">{t("shell.photos.invalid")}</span>}
      {!!items.length && (
        <details open>
          <summary>{t("shell.photos.list")} ({items.length})</summary>
          <ol>
            {items.map((item, index) => (
              <li key={item.id}>
                <button type="button" className="cc-action" data-local-edit={index}
                  onClick={() => setDrafts({ items, active: item })}>
                  {index + 1}. <bdi>{item.filename}</bdi>
                </button>
                <button type="button" className="cc-action" data-local-remove={index}
                  aria-label={t("shell.photos.remove") + " " + String(index + 1) + " · " + item.filename}
                  onClick={() => keep(items.filter((other) => other !== item))}>×</button>
              </li>
            ))}
          </ol>
          <small>{t("shell.photos.draft")}</small>
          {items.length > 1 && (
            <button type="button" className="cc-action" data-local-clear onClick={() => keep([])}>
              {t("shell.photos.clear")}
            </button>
          )}
        </details>
      )}
    </div>
  );
}
