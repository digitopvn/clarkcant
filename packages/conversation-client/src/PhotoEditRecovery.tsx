import { useCallback, useEffect, useState, type ReactElement } from "react";

import type { ImageEditView } from "@clarkcant/contracts";

import type { AttachmentChip } from "./attachments.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import type { MessageKey } from "./i18n/messages.ts";
import type { PhotoServiceClient } from "./photo-service-job.ts";

/** What a service edit still needs from the person, one per picture, as the node remembers it. */
export function unfinishedEdits(edits: readonly ImageEditView[]): ImageEditView[] {
  const newest = new Map<string, ImageEditView>();
  for (const edit of edits) {
    if (edit.decision !== "open" && edit.decision !== "adopted") continue;
    if (!newest.has(edit.source.attachmentId)) newest.set(edit.source.attachmentId, edit);
  }
  return [...newest.values()];
}

function stateOf({ decision, state }: ImageEditView): "adopted" | "working" | "ready" | "failed" | "unknown" {
  if (decision === "adopted") return "adopted";
  return state === "submitting" || state === "running" ? "working" : state;
}

/**
 * Photo edits of this conversation that an image service was asked for and that are not finished with.
 *
 * The versions live in the page, but a request, its result and what it cost live on the node. This is the way back to
 * them after a reload, a restart or a message that already took the photo along. It opens the editor and starts nothing.
 */
export function PhotoEditRecovery({ client, conversationId, held, tick, onOpen }: {
  client: PhotoServiceClient & { attachmentBlob(attachmentId: string): Promise<Blob> };
  conversationId: string;
  /** Whether a photo that is still attached here already holds this result among its versions. */
  held: (edit: ImageEditView) => boolean;
  /** Changes when the editor closed, which is when a decision may have been made. */
  tick: number;
  onOpen: (photo: AttachmentChip & { localImage: Blob; attachmentId: string }) => void;
}): ReactElement | null {
  const t = useT();
  const [edits, setEdits] = useState<ImageEditView[]>([]);
  const [problem, setProblem] = useState("");
  const [asked, setAsked] = useState(0);
  const refresh = useCallback(() => setAsked((count) => count + 1), []);
  const working = edits.some((edit) => stateOf(edit) === "working");

  useEffect(() => {
    let live = true;
    // A node that cannot answer now leaves the list as it was. The next look, or the next visit, fills it in.
    client.imageEdits({ conversationId }).then((found) => { if (live) setEdits(unfinishedEdits(found)); }, () => undefined);
    return () => { live = false; };
  }, [client, conversationId, tick, asked]);
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => { if (!document.hidden) refresh(); }, 3_000);
    return () => window.clearInterval(timer);
  }, [working, refresh]);
  useEffect(() => {
    const look = () => { if (!document.hidden) refresh(); };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [refresh]);

  const open = async ({ source }: ImageEditView) => {
    const { attachmentId, filename, copy } = source;
    setProblem("");
    try {
      const localImage = await client.attachmentBlob(attachmentId);
      onOpen({ id: `edit-${attachmentId}`, filename, mime: copy?.from ?? "image/png", sizeBytes: localImage.size, state: "ready", attachmentId, localImage });
    } catch {
      setProblem(fillMessage(t("photo.edits.openFailed"), { name: filename }));
    }
  };
  const discard = async ({ requestId, source }: ImageEditView) => {
    setProblem("");
    try {
      await client.decideImageEdit(requestId, "discarded");
    } catch {
      setProblem(fillMessage(t("photo.edits.discardFailed"), { name: source.filename }));
    }
    refresh();
  };

  const shown = edits.filter((edit) => !held(edit));
  if (shown.length === 0 && problem === "") return null;
  return (
    <section className="cc-tray" data-photo-edits="true" aria-label={t("photo.edits.label")}>
      <ul className="cc-photo-edits">
        {shown.map((edit) => {
          const state = stateOf(edit);
          const { filename } = edit.source;
          return (
            <li key={edit.requestId} className="cc-tray-chip" data-photo-edits-item={edit.requestId} data-photo-edits-state={state}>
              <span className="cc-chip-info">
                <bdi className="cc-chip-name" title={filename}>{filename}</bdi>
                <span className="cc-chip-size">{t(`photo.edits.${state}` satisfies MessageKey)}</span>
              </span>
              <button type="button" className="cc-action" data-photo-edits-open aria-label={fillMessage(t("photo.edits.openName"), { name: filename })}
                onClick={() => void open(edit)}>{t("photo.edits.open")}</button>
              {state !== "working" && (
                <button type="button" className="cc-action" data-photo-edits-discard
                  aria-label={fillMessage(t("photo.edits.discardName"), { name: filename })} onClick={() => void discard(edit)}>
                  {t("photo.discard")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {problem !== "" && <p className="cc-tray-note" role="alert">{problem}</p>}
    </section>
  );
}
