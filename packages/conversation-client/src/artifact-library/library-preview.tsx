import type { ArtifactKindIcon, ArtifactTarget } from "@clarkcant/contracts";
import { type ReactElement, useEffect, useState } from "react";

import type { GatewayClient } from "../api.ts";
import { useNearViewport } from "../near-viewport.ts";
import { tableRows } from "./library-format.ts";
import { LibraryIcon } from "./library-icons.tsx";

/**
 * A preview is the file's own content, read through the same routes that open it. A thing whose content the host cannot
 * show is drawn as its kind's icon: nothing is mocked up to look like a document.
 */

export type FileTarget = Extract<ArtifactTarget, { source: "artifact" | "attachment" }>;
export type PreviewClient = Pick<GatewayClient, "artifactContent" | "attachmentBlob">;
export type PreviewShape = "image" | "table" | "text" | "none";

/** The largest file read just to draw it. */
export const PREVIEW_LIMITS = Object.freeze({ imageBytes: 4 * 1024 * 1024, textBytes: 256 * 1024 });

export function previewShape(mimeType: string, sizeBytes: number): PreviewShape {
  // SVG is markup a browser can run when opened on its own, so it is not drawn from an object URL.
  if (mimeType.startsWith("image/") && mimeType !== "image/svg+xml") return sizeBytes <= PREVIEW_LIMITS.imageBytes ? "image" : "none";
  if (sizeBytes > PREVIEW_LIMITS.textBytes) return "none";
  if (mimeType === "text/csv" || mimeType === "text/tab-separated-values") return "table";
  return mimeType.startsWith("text/") || mimeType === "application/json" ? "text" : "none";
}

export type FileContent =
  | { status: "idle" | "loading" | "failed" }
  | { status: "ready"; shape: "image"; url: string }
  | { status: "ready"; shape: "table" | "text"; text: string };

/** The file's content in the shape it can be drawn, read once it is wanted. An object URL is released with its user. */
export function useFileContent(client: PreviewClient, target: FileTarget, shape: PreviewShape, wanted: boolean): FileContent {
  const [content, setContent] = useState<FileContent>({ status: "idle" });
  const id = target.source === "artifact" ? target.artifactId : target.attachmentId;
  const source = target.source;

  useEffect(() => {
    if (!wanted || shape === "none") return undefined;
    const controller = new AbortController();
    let url: string | undefined;
    setContent({ status: "loading" });
    const read = source === "artifact" ? client.artifactContent(id, controller.signal) : client.attachmentBlob(id, controller.signal);
    void read
      .then(async (blob) => {
        if (controller.signal.aborted) return;
        if (shape === "image") {
          url = URL.createObjectURL(blob);
          setContent({ status: "ready", shape, url });
          return;
        }
        const text = await blob.text();
        if (!controller.signal.aborted) setContent({ status: "ready", shape, text });
      })
      .catch(() => {
        if (!controller.signal.aborted) setContent({ status: "failed" });
      });
    return () => {
      controller.abort();
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, [client, id, source, shape, wanted]);

  return content;
}

export function TablePreview({ text, mimeType, rows, columns }: { text: string; mimeType: string; rows: number; columns: number }): ReactElement {
  const cells = tableRows(text, mimeType === "text/tab-separated-values" ? "\t" : ",", rows, columns);
  return (
    <table className="cc-library-table">
      <tbody>
        {cells.map((row, at) => (
          <tr key={at}>
            {row.map((cell, column) => (
              <td key={column}>{cell}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The small picture on a card. Read only once the card is near the screen. */
export function CardPreview({
  client,
  target,
  sizeBytes,
  icon,
}: {
  client: PreviewClient;
  target: ArtifactTarget;
  sizeBytes: number | undefined;
  icon: ArtifactKindIcon;
}): ReactElement {
  if (target.source === "artifact" || target.source === "attachment") {
    return <FileCardPreview client={client} target={target} sizeBytes={sizeBytes ?? 0} icon={icon} />;
  }
  return (
    <span className="cc-library-preview" aria-hidden="true">
      <span className="cc-library-preview-icon" data-icon={icon}>
        <LibraryIcon name={icon} size={32} />
      </span>
    </span>
  );
}

function FileCardPreview({
  client,
  target,
  sizeBytes,
  icon,
}: {
  client: PreviewClient;
  target: FileTarget;
  sizeBytes: number;
  icon: ArtifactKindIcon;
}): ReactElement {
  const [element, setElement] = useState<HTMLSpanElement | null>(null);
  const shape = previewShape(target.mimeType, sizeBytes);
  const near = useNearViewport(element, shape !== "none");
  const content = useFileContent(client, target, shape, near);
  return (
    <span className="cc-library-preview" aria-hidden="true" ref={setElement} data-preview={content.status === "ready" ? content.shape : "none"}>
      {content.status !== "ready" ? (
        <span className="cc-library-preview-icon" data-icon={icon}>
          <LibraryIcon name={icon} size={32} />
        </span>
      ) : content.shape === "image" ? (
        <img src={content.url} alt="" />
      ) : content.shape === "table" ? (
        <TablePreview text={content.text} mimeType={target.mimeType} rows={6} columns={4} />
      ) : (
        <span className="cc-library-preview-text">{content.text.slice(0, 600)}</span>
      )}
    </span>
  );
}
