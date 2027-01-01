import type { ReactElement, ReactNode, RefObject } from "react";

import type { GatewayClient } from "./api.ts";
import { Orb } from "./Orb.tsx";
import { BackgroundSessionsMark } from "./background-sessions-mark.tsx";
import { InboxMark } from "./inbox/inbox-mark.tsx";
import { useT } from "./i18n/locale-context.tsx";
import type { ResolvedOrbProfile } from "./orb-profile.ts";
import type { ConnectionState } from "./use-connection-status.ts";

export interface ConversationHeaderProps {
  client: GatewayClient;
  connection: ConnectionState;
  backgroundTick: number;
  /** An agent's work ended or began: the conversations the node has written that in. */
  onWorkMoved?: (conversationIds: readonly string[]) => void;
  /** The conversation on screen, and the way to another one, for work that was asked for elsewhere. */
  conversationId?: string | undefined;
  onOpenConversation?: ((conversationId: string) => void) | undefined;
  /** Changes when something may have changed the inbox, so its mark reads again now. */
  inboxRefreshKey: string;
  shell: RefObject<HTMLDivElement | null>;
  orbProfile: ResolvedOrbProfile | undefined;
  onHome: () => void;
  onOpenSettings: () => void;
  onOpenInbox: () => void;
  /** The way to the canvas, once there is something on it. */
  canvasMark?: ReactNode;
}

/**
 * The header: the way back to the start screen, the connection status, the background-work mark,
 * the inbox mark and the one settings affordance.
 *
 * The logo is a button rather than a decorated div so it can be reached and announced: a click
 * target only a mouse can find is half a control. The status dot reports the gateway, not the
 * model — "Ready" means the runtime answered, not that a provider credential is configured.
 */
export function ConversationHeader({
  client,
  connection,
  backgroundTick,
  onWorkMoved,
  conversationId,
  onOpenConversation,
  inboxRefreshKey,
  shell,
  orbProfile,
  onHome,
  onOpenSettings,
  onOpenInbox,
  canvasMark,
}: ConversationHeaderProps): ReactElement {
  const t = useT();
  return (
    <header className="cc-header">
      <button
        type="button"
        className="cc-brand"
        data-home="true"
        onClick={onHome}
        title={t("shell.header.restartTitle")}
        aria-label={t("shell.header.restartAria")}
      >
        <Orb size={30} className="cc-orb" label="" pointerTarget={shell} {...(orbProfile === undefined ? {} : { profile: orbProfile })} />
        <span>ClarkCant</span>
      </button>
      <LayoutSlot name="context" />
      <div className="cc-header-end">
        <div className="cc-status" role="status" aria-live="polite" data-connection={connection}>
          <span className="cc-dot" data-state={connection} aria-hidden="true" />
          <span className="cc-status-label">
            {connection === "ready" ? t("shell.status.ready") : connection === "connecting" ? t("shell.status.connecting") : t("shell.status.offline")}
          </span>
        </div>
        {/* The work behind the conversation. Absent while there is none: a header that always said "0" would be a
            permanent line of noise, and the count only matters when it is not zero. `backgroundTick` is what makes it
            appear at once for work that may already be over by the next poll. */}
        <LayoutSlot name="start" />
        <BackgroundSessionsMark
          client={client}
          refreshKey={backgroundTick}
          conversationId={conversationId}
          onOpenConversation={onOpenConversation}
          {...(onWorkMoved === undefined ? {} : { onWorkMoved })}
        />
        {/* The way to the inbox, always there once the node answers; it carries a count while something waits or is new. */}
        <InboxMark client={client} refreshKey={inboxRefreshKey} onOpen={onOpenInbox} />
        {canvasMark}
        <LayoutSlot name="theme" />
        <SettingsButton onClick={onOpenSettings} />
        <LayoutSlot name="end" />
      </div>
    </header>
  );
}

/**
 * An empty place in the header where a layout puts its own controls, so they sit in reading and tab order where they are
 * drawn. It makes no box, so the classic header is laid out as if it were not there.
 */
function LayoutSlot({ name }: { name: "context" | "start" | "theme" | "end" }): ReactElement {
  return <div data-stage-slot={name} style={{ display: "contents" }} />;
}

export function SettingsButton({ onClick, orb = false, ref }: {
  onClick: () => void;
  orb?: boolean;
  ref?: RefObject<HTMLButtonElement | null>;
}): ReactElement {
  const t = useT();
  return (
    <button
      type="button"
      ref={ref}
      className="cc-icon-btn"
      aria-label={t("settings.title")}
      title={t("settings.title")}
      data-settings={orb ? undefined : "true"}
      data-widget-library-anchor={orb ? undefined : "true"}
      data-desktop-settings={orb ? "true" : undefined}
      onClick={onClick}
    >
      <svg className="cc-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v0a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z" />
      </svg>
    </button>
  );
}
