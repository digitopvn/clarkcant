import { useEffect, useState, type ReactElement, type ReactNode } from "react";

import type { SceneItem, SceneItemContents } from "@clarkcant/contracts";

import { AgentWords } from "../agent-work.tsx";
import { desktopDialogLabels } from "../artifact-messages.ts";
import { saveForPerson } from "../download.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { CanvasController } from "./canvas-controller.ts";
import type { NoteDraft } from "./canvas-state.ts";
import { WidgetBoundary } from "../widget-boundary.tsx";
import { CanvasWidget, useCanvasHome } from "./canvas-widget.tsx";
import { activityOf, stateSentence } from "./item-names.ts";

export interface CanvasBodyProps {
  item: SceneItem;
  title: string;
  contents: SceneItemContents | undefined;
  /** Its widget may run now (`chooseLive`). */
  running: boolean;
  /** Its widget is being shown by the chat beside the canvas, so here is only the place it keeps. */
  inChat: boolean;
  note: NoteDraft | undefined;
  controller: CanvasController;
  /** Show an item where it came from, or `undefined` when it did not come from a conversation this app can open. */
  openInChat: (item: SceneItem) => (() => void) | undefined;
}

/** What an item shows below its name: the thing itself, or a card saying what it is and why it is not drawn. */
export function CanvasBody(props: CanvasBodyProps): ReactElement {
  const { item, title, contents, running, inChat, controller } = props;
  const openInChat = props.openInChat(item);
  const t = useT();
  const { target } = item;
  if (target.kind === "note") return <CanvasNote {...props} />;

  const wrong = contents === undefined ? undefined : stateSentence(contents, t);
  if (wrong !== undefined) {
    return (
      <Card summary={contents?.summary} said={wrong} tone="warning">
        {openInChat !== undefined && contents?.state !== "missing" && <CardButton onClick={openInChat} label={t("canvas.do.openInChat")} />}
      </Card>
    );
  }
  if (target.kind === "widget") {
    if (contents === undefined) return <Card said={t("canvas.card.opening")} />;
    if (inChat) {
      return (
        <Card summary={contents.summary} said={t("canvas.away.there")}>
          <CardButton label={t("canvas.away.take")} onClick={() => controller.bringBack(target.instanceId)} />
        </Card>
      );
    }
    // Within what this screen runs at once, being chosen is what starts it: `chooseLive` puts what is selected first.
    if (!running) {
      return (
        <Card summary={contents.summary}>
          <CardButton label={t("canvas.card.start")} onClick={() => controller.select([item.itemId])} />
        </Card>
      );
    }
    return (
      <WidgetBoundary
        fallback={(again) => (
          <Card summary={contents.summary} said={t("canvas.card.failed")} tone="warning">
            <CardButton label={t("canvas.card.again")} onClick={again} />
          </Card>
        )}
      >
        <CanvasWidget target={target} contents={contents} title={title} />
      </WidgetBoundary>
    );
  }
  if (target.kind === "artifact") return <CanvasFile artifactId={target.artifactId} title={title} contents={contents} />;
  const going = activityOf(contents, t);
  return (
    <Card summary={contents?.summary}>
      {going !== undefined && (
        <span className="cc-badge" data-tone={going.tone === "calm" ? undefined : going.tone} data-canvas-activity={going.activity}>
          {going.words}
        </span>
      )}
      <AgentWords agent={contents?.agentWords?.agent} words={contents?.agentWords?.words} />
      {openInChat !== undefined && <CardButton label={t(target.kind === "conversation" ? "canvas.do.openConversation" : "canvas.do.openInChat")} onClick={openInChat} />}
    </Card>
  );
}

/** `download`: the button hands a file to the computer, so the page's press guard covers it. */
function CardButton({ label, onClick, download }: { label: string; onClick: () => void; download?: true }): ReactElement {
  return (
    <button type="button" className="cc-action" data-press-guard={download} onClick={onClick}>
      {label}
    </button>
  );
}

function Card({ summary, said, tone, children }: { summary?: string | null | undefined; said?: string; tone?: "warning"; children?: ReactNode }): ReactElement {
  return (
    <div className="cc-canvas-card" data-canvas-fallback={tone === "warning" ? "true" : undefined}>
      {said !== undefined && (
        <p className="cc-canvas-said" data-tone={tone}>
          {said}
        </p>
      )}
      {summary != null && <p className="cc-canvas-summary">{summary}</p>}
      {children}
    </div>
  );
}

/** Words of the person's own. Kept when they leave the field, and on this device until then. */
function CanvasNote({ item, title, note, controller }: CanvasBodyProps): ReactElement {
  const t = useT();
  return (
    <textarea
      className="cc-canvas-note"
      aria-label={item.title === null ? t("canvas.note.label") : title}
      placeholder={t("canvas.note.placeholder")}
      value={note?.text ?? item.note ?? ""}
      data-canvas-note={item.itemId}
      onChange={(event) => controller.writeNote(item.itemId, event.target.value)}
      onBlur={() => controller.keepNote(item.itemId)}
    />
  );
}

/** A file the node keeps: a picture is shown, and any of them can be saved. */
function CanvasFile({ artifactId, title, contents }: { artifactId: string; title: string; contents: SceneItemContents | undefined }): ReactElement {
  const t = useT();
  const { client } = useCanvasHome();
  const picture = contents?.look === "image";
  const [source, setSource] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState<"read" | "save" | undefined>(undefined);
  useEffect(() => {
    if (!picture) return;
    const reading = new AbortController();
    let url: string | undefined;
    void client
      .artifactContent(artifactId, reading.signal)
      .then((blob) => {
        if (reading.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSource(url);
      })
      .catch(() => {
        if (!reading.signal.aborted) setFailed("read");
      });
    return () => {
      reading.abort();
      if (url !== undefined) URL.revokeObjectURL(url);
    };
  }, [artifactId, client, picture]);
  const save = (): void => {
    setFailed(undefined);
    void client
      .exportArtifact(artifactId, title)
      .then((file) => saveForPerson(file.blob, file.filename, { mimeType: file.mimeType, labels: desktopDialogLabels(t) }))
      .catch(() => setFailed("save"));
  };
  return (
    <Card summary={source === undefined ? contents?.summary : undefined} {...(failed === undefined ? {} : { said: t(failed === "read" ? "canvas.file.unread" : "canvas.file.unsaved"), tone: "warning" as const })}>
      {source !== undefined && <img className="cc-canvas-picture" src={source} alt={title} draggable={false} />}
      <CardButton download label={t("canvas.file.save")} onClick={save} />
    </Card>
  );
}
