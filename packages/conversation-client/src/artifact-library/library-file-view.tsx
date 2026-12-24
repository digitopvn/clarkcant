import type { ArtifactLibraryItem } from "@clarkcant/contracts";
import { type ReactElement, useEffect, useRef, useState } from "react";

import type { GatewayClient } from "../api.ts";
import { desktopDialogLabels } from "../artifact-messages.ts";
import { saveForPerson } from "../download.ts";
import { useT } from "../i18n/locale-context.tsx";
import { LibraryIcon } from "./library-icons.tsx";
import { type FileTarget, type PreviewClient, TablePreview, previewShape, useFileContent } from "./library-preview.tsx";

/** One file, shown inside the library: its content where the host can draw it, and the two things to do with it. */

export type FileViewClient = PreviewClient & Pick<GatewayClient, "exportArtifact">;

const SHOWN_TEXT_CHARS = 20_000;
const SHOWN_ROWS = 200;
const SHOWN_COLUMNS = 30;

export function LibraryFileView({
  client,
  item,
  target,
  meta,
  onBack,
  onShowConversation,
  asking,
}: {
  client: FileViewClient;
  item: ArtifactLibraryItem;
  target: FileTarget;
  meta: string;
  onBack: () => void;
  /** Absent when the file has no conversation, or the person cannot be taken to it now. */
  onShowConversation: (() => void) | undefined;
  /** What the file's kind offers to ask Clark about it, for a kind that opens that way. */
  asking?: { kind: string; onAsk: () => void } | undefined;
}): ReactElement {
  const t = useT();
  const back = useRef<HTMLButtonElement>(null);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const shape = previewShape(target.mimeType, item.sizeBytes ?? 0);
  const content = useFileContent(client, target, shape, true);

  useEffect(() => back.current?.focus(), [item.itemId]);

  const download = async (): Promise<void> => {
    setDownloadFailed(false);
    try {
      if (target.source === "artifact") {
        const exported = await client.exportArtifact(target.artifactId, item.title);
        const mimeType = exported.mimeType === "" ? target.mimeType : exported.mimeType;
        await saveForPerson(exported.blob, exported.filename, { mimeType, labels: desktopDialogLabels(t) });
        return;
      }
      const blob = await client.attachmentBlob(target.attachmentId);
      await saveForPerson(blob, item.title, { mimeType: target.mimeType, labels: desktopDialogLabels(t) });
    } catch {
      setDownloadFailed(true);
    }
  };

  const clipped = content.status === "ready" && content.shape === "text" && content.text.length > SHOWN_TEXT_CHARS;

  return (
    <section className="cc-library-view" aria-labelledby="cc-library-view-title" data-library-view={item.itemId}>
      <div className="cc-library-view-head">
        <button type="button" className="cc-icon-btn" onClick={onBack} aria-label={t("artifacts.back")} ref={back}>
          <LibraryIcon name="back" />
        </button>
        <div className="cc-library-view-name">
          <h3 id="cc-library-view-title">{item.title}</h3>
          <p>{meta}</p>
        </div>
        {asking !== undefined && (
          <button type="button" className="cc-action" onClick={asking.onAsk} data-library-ask="true">
            {t("artifacts.useKind").replace("{kind}", () => asking.kind)}
          </button>
        )}
        {onShowConversation !== undefined && (
          <button type="button" className="cc-action" onClick={onShowConversation} data-library-show-conversation="true">
            {t("artifacts.showConversation")}
          </button>
        )}
        <button type="button" className="cc-action" onClick={() => void download()} data-library-download="true">
          <LibraryIcon name="download" size={16} />
          {t("artifacts.download")}
        </button>
      </div>
      {downloadFailed && (
        <p className="cc-library-note" role="alert">
          {t("artifacts.downloadFailed")}
        </p>
      )}
      <div className="cc-library-view-body" tabIndex={0}>
        {shape === "none" ? (
          <p className="cc-library-note">{t("artifacts.preview.none")}</p>
        ) : content.status === "failed" ? (
          <p className="cc-library-note" role="alert">
            {t("artifacts.preview.failed")}
          </p>
        ) : content.status !== "ready" ? (
          <p className="cc-library-note" role="status">
            {t("artifacts.preview.reading")}
          </p>
        ) : content.shape === "image" ? (
          <img src={content.url} alt={item.title} />
        ) : content.shape === "table" ? (
          <TablePreview text={content.text} mimeType={target.mimeType} rows={SHOWN_ROWS} columns={SHOWN_COLUMNS} />
        ) : (
          <pre>{content.text.slice(0, SHOWN_TEXT_CHARS)}</pre>
        )}
        {clipped && <p className="cc-library-note">{t("artifacts.preview.clipped")}</p>}
      </div>
    </section>
  );
}
