import { Component, createContext, useContext, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";

import type { AttachmentRef, SceneItem, SceneItemContents } from "@clarkcant/contracts";

import type { GatewayClient, Timeline } from "../api.ts";
import type { SurfaceBlockRef } from "../blocks.tsx";
import { useT } from "../i18n/locale-context.tsx";
import { SurfaceViewScope, SurfaceViewStoreProvider, type SurfaceViewStore } from "../surface-view-state.tsx";
import { useConversationTimeline } from "../use-conversation-timeline.ts";
import { useSurfaceRenderer } from "../use-surface-renderer.tsx";
import { LiveSlot } from "./live-surfaces.tsx";

/** What the conversation on screen lends the canvas, so both draw its widgets with one renderer and one set of views. */
export interface CanvasHome {
  client: GatewayClient;
  conversationId: string | undefined;
  renderSurface: (input: SurfaceBlockRef) => ReactElement;
  instanceById: ReadonlyMap<string, Timeline["instances"][number]>;
  messages: Timeline["messages"];
  views: SurfaceViewStore;
  applyTimeline: (timeline: Timeline) => void;
  refreshTimeline: () => void;
  /** Counts actions carried out elsewhere, such as by voice; a live widget reads itself again when it changes. */
  liveRefresh: number;
  onAttachArtifact?: ((attachment: AttachmentRef) => void) | undefined;
}

const CanvasHomeContext = createContext<CanvasHome | undefined>(undefined);
export const CanvasHomeProvider = CanvasHomeContext.Provider;

/** In a context, so a reply that changes the conversation draws the widgets that read it again and not every item. */
export function useCanvasHome(): CanvasHome {
  const home = useContext(CanvasHomeContext);
  if (home === undefined) throw new Error("a canvas item is drawn inside a CanvasHomeProvider");
  return home;
}

type WidgetTarget = Extract<SceneItem["target"], { kind: "widget" }>;

const ignore = (): void => undefined;

/** The widget by its own id, with no snapshot: on the canvas it is always as it is now. */
function blockOf(target: WidgetTarget, contents: SceneItemContents, revision: number): SurfaceBlockRef {
  return {
    instanceId: target.instanceId,
    definitionId: contents.definitionId ?? "",
    textAlternative: contents.summary ?? contents.name ?? "",
    revision,
    snapshotId: "",
    bundleRef: undefined,
    catalogDigest: undefined,
    capturedAt: undefined,
    stale: false,
    bare: true,
  };
}

/** Where the conversation keeps this widget's view: under the newest message that shows it (`TimelineMessageRow`). */
function scopeIn(messages: Timeline["messages"], instanceId: string): string | undefined {
  for (const message of messages.toReversed()) {
    const index = message.blocks.findIndex((block) => (block.snapshot as { instanceId?: unknown } | undefined)?.instanceId === instanceId);
    if (index !== -1) return `${message.messageId}#${String(index)}`;
  }
  return undefined;
}

function Opening(): ReactElement {
  const t = useT();
  return (
    <p className="cc-canvas-said" role="note">
      {t("canvas.card.opening")}
    </p>
  );
}

/** One widget, drawn by the renderer the conversation uses and under the same instance. */
export function CanvasWidget({ target, contents, title }: { target: WidgetTarget; contents: SceneItemContents; title: string }): ReactElement {
  const home = useCanvasHome();
  const here = target.conversationId === home.conversationId;
  if (contents.live) {
    return (
      <LiveSlot
        view="canvas"
        client={home.client}
        conversationId={target.conversationId}
        instanceId={target.instanceId}
        title={title}
        refreshSignal={home.liveRefresh + (Date.parse(contents.changedAt) || 0)}
        // What Clark changed in a table is there before the person's next edit, which one made on older rows is refused.
        knownRevision={here ? home.instanceById.get(target.instanceId)?.revision : undefined}
        onTimeline={here ? home.applyTimeline : ignore}
        {...(here && home.onAttachArtifact !== undefined ? { onAttachArtifact: home.onAttachArtifact } : {})}
      />
    );
  }
  return here ? <HomeWidget target={target} contents={contents} home={home} /> : <VisitingWidget target={target} contents={contents} client={home.client} />;
}

function HomeWidget({ target, contents, home }: { target: WidgetTarget; contents: SceneItemContents; home: CanvasHome }): ReactElement {
  const instance = home.instanceById.get(target.instanceId);
  if (instance === undefined) return <Opening />;
  return (
    <SurfaceViewStoreProvider store={home.views}>
      <SurfaceViewScope id={scopeIn(home.messages, target.instanceId) ?? `canvas#${target.instanceId}`}>
        {home.renderSurface(blockOf(target, contents, instance.revision))}
      </SurfaceViewScope>
    </SurfaceViewStoreProvider>
  );
}

/** A widget of a conversation that is not on screen. It reads that conversation for itself, and only what it draws. */
function VisitingWidget({ target, contents, client }: { target: WidgetTarget; contents: SceneItemContents; client: GatewayClient }): ReactElement {
  const t = useT();
  const { conversationId, instanceId } = target;
  const reach = useMemo(() => ({ shownElsewhere: [instanceId], pageLimit: 1 }), [instanceId]);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const held = useConversationTimeline(client, conversationId, undefined, () => setProblem(t("canvas.state.missing")), reach);
  const { reportPresent, refreshTimeline } = held;
  useEffect(() => reportPresent([]), [reportPresent]);
  const { changedAt } = contents;
  const readAt = useRef(changedAt);
  useEffect(() => {
    if (readAt.current === changedAt) return;
    readAt.current = changedAt;
    refreshTimeline();
  }, [changedAt, refreshTimeline]);
  const draw = useSurfaceRenderer({ ...held, t, client, setError: setProblem, liveTrigger: useRef(null) });
  const instance = held.instanceById.get(instanceId);
  return (
    <>
      {instance === undefined ? problem === undefined && <Opening /> : draw(blockOf(target, contents, instance.revision))}
      {problem !== undefined && (
        <p className="cc-canvas-said" role="alert">
          {problem}
        </p>
      )}
    </>
  );
}

/** A widget that throws while it is drawn takes its own place with it and nothing else on the canvas. */
export class WidgetBoundary extends Component<{ fallback: (again: () => void) => ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override render(): ReactNode {
    return this.state.failed ? this.props.fallback(() => this.setState({ failed: false })) : this.props.children;
  }
}
