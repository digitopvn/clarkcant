/**
 * The stage layout around the conversation: the Orb in the middle, the header's extra controls, the command bar's Stop and
 * the chat drawer.
 *
 * It holds no conversation state of its own. History, the draft, pins, the canvas and running work stay with the
 * conversation, so switching layouts or closing the drawer changes what is on screen and nothing else.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactElement, type RefObject } from "react";
import { createPortal } from "react-dom";

import type { ResolvedColorScheme } from "@clarkcant/contracts";

import { StageAgents } from "../agents/stage-agents.tsx";
import type { GatewayClient } from "../api.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { ComposerReferencesState } from "../use-composer-references.ts";
import { OrbAura, type OrbSatellite } from "../orb-aura.tsx";
import { Orb } from "../Orb.tsx";
import type { ResolvedOrbProfile } from "../orb-profile.ts";
import type { ConnectionState } from "../use-connection-status.ts";
import { ORB_RADIUS } from "../use-hero-orb-layout.ts";
import { holdTranscriptEnd } from "../hold-transcript-end.ts";
import { useNodeEvents } from "../use-node-events.ts";
import { auraState, runningSatellites } from "./orb-state.ts";
import { ProjectPill } from "./project-pill.tsx";
import { loadShell, showStageView, useShownShell } from "./shell-store.ts";
import { StageLinks } from "./stage-links.tsx";
import { showStageSlots, useStageVoice, useStageWaiting } from "./stage-presence.ts";
import { followStagePalette, installStageLayout } from "./stage-sheets.ts";

export interface StageShellProps {
  client: GatewayClient;
  /** The window is the Orb or the voice bar, which have their own surfaces. */
  compact: boolean;
  connection: ConnectionState;
  listening: boolean;
  /** Nothing has been said yet, so the Orb is all there is to look at. */
  hero: boolean;
  /** Something this conversation started is running, so it can be stopped. */
  working: boolean;
  /** Changes when this window has just started background work, so it is counted at once. */
  workKey: number;
  orbProfile: ResolvedOrbProfile | undefined;
  resolvedTheme: ResolvedColorScheme;
  onToggleScheme: (scheme: ResolvedColorScheme) => void;
  model: string | undefined;
  /** The chord that changes the model, as this keyboard spells it, when the node has profiles to change between. */
  modelShortcut: string | undefined;
  onOpenModel: () => void;
  onTalk: () => void;
  onOpenLibrary: () => void;
  conversationId: string | undefined;
  /** Opens the view of the coding agents, on one run when it is named. */
  onOpenAgents: (runId?: string) => void;
  onManageAgents: () => void;
  /** The conversation's own stop: the reply being written and the actions running in this conversation. */
  onStop: () => void;
  composerInput: RefObject<HTMLTextAreaElement | null>;
  /** The composer's references and the conversation, which the header's project pill reads and adds to. */
  references: ComposerReferencesState;
  messages: readonly { readonly blocks: readonly Record<string, unknown>[] }[];
}

export function StageShell(props: StageShellProps): ReactElement {
  const layout = useShownShell();
  const [shell, setShell] = useState<HTMLDivElement | null>(null);
  const anchor = useCallback((node: HTMLSpanElement | null) => {
    setShell(node?.closest<HTMLDivElement>(".cc-shell") ?? null);
  }, []);
  const { client } = props;

  useEffect(() => {
    loadShell(client).catch(() => {
      // The layout remembered on this device stays; the Settings row reports a node that cannot answer.
    });
  }, [client]);

  return (
    <>
      <span ref={anchor} hidden />
      {layout === "stage" && !props.compact && shell !== null ? <Stage {...props} shell={shell} /> : null}
    </>
  );
}

/**
 * How wide the Orb is: large on the stage, smaller on an empty one so the first words fit under it, and small beside an
 * open chat. A short or narrow window scales it down.
 */
function orbDiameter(chatOpen: boolean, hero: boolean): number {
  if (chatOpen) return 104;
  if (typeof window === "undefined") return 240;
  const { innerWidth: width, innerHeight: height } = window;
  const [largest, ofHeight, ofWidth] = width < 600 ? [176, hero ? 0.18 : 0.22, 0.45] : hero ? [240, 0.27, 0.5] : [260, 0.29, 0.42];
  return Math.round(Math.max(112, Math.min(largest, height * ofHeight, width * ofWidth)));
}

/** Whether the window holds cards beside the Orb, or beside the chat drawer. Narrower, they stay in the transcript. */
function roomForCards(chatOpen: boolean): boolean {
  if (typeof window === "undefined") return false;
  return chatOpen ? window.innerWidth >= 900 && window.innerHeight >= 600 : window.innerWidth >= 1180 && window.innerHeight >= 640;
}

function useWindowFit(chatOpen: boolean, hero: boolean): { diameter: number; room: boolean } {
  const [fit, setFit] = useState(() => ({ diameter: orbDiameter(chatOpen, hero), room: roomForCards(chatOpen) }));
  useLayoutEffect(() => {
    const measure = (): void => {
      const next = { diameter: orbDiameter(chatOpen, hero), room: roomForCards(chatOpen) };
      setFit((current) => (current.diameter === next.diameter && current.room === next.room ? current : next));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [chatOpen, hero]);
  return fit;
}

/**
 * The work running on the node, one satellite each. Read again when the node says work changed, and at once when
 * `refreshKey` changes, so a piece that was just started does not wait to be told.
 */
function useRunningWork(client: GatewayClient, refreshKey: number): readonly OrbSatellite[] {
  const [running, setRunning] = useState<readonly OrbSatellite[]>([]);
  useNodeEvents(client, {
    topics: ["work.changed"],
    refreshKey,
    load: (live) =>
      client.work().then(
        (work) => {
          if (!live()) return;
          const next = runningSatellites(work);
          setRunning((current) => (current.map((entry) => entry.id).join() === next.map((entry) => entry.id).join() ? current : next));
        },
      ),
  });
  return running;
}

/** Parts of the page the conversation draws, which the stage adds to or lays out around. */
interface Targets {
  status: Element | null;
  context: Element | null;
  model: Element | null;
  theme: Element | null;
  chat: Element | null;
  composer: Element | null;
  /** The controls of an open voice session that is out of the way, as a bar. */
  voiceBar: Element | null;
  canvasOpen: boolean;
  pinned: boolean;
  /** A widget or a dashboard opened to be worked in, which takes the stage (`editor-window-styles.ts`). */
  openView: boolean;
}

const NO_TARGETS: Targets = { status: null, context: null, model: null, theme: null, chat: null, composer: null, voiceBar: null, canvasOpen: false, pinned: false, openView: false };

function applePlatform(): boolean {
  return typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.platform);
}

/*
 * Opening another conversation draws the conversation again from nothing. The drawer is how the person is looking, not
 * part of a conversation, so it stays as they had it until the page is loaded again.
 */
let drawerLeftOpen = false;

function Stage({ shell, ...props }: StageShellProps & { shell: HTMLDivElement }): ReactElement {
  const { client, connection, listening, working, composerInput } = props;
  const t = useT();
  const [chatOpen, setChatOpen] = useState(drawerLeftOpen);
  useEffect(() => {
    drawerLeftOpen = chatOpen;
  }, [chatOpen]);
  // The statusline is folded away on the stage until it is asked for; the drawer, being the chat, always shows it.
  const [statusOpen, setStatusOpen] = useState(false);
  const [targets, setTargets] = useState<Targets>(NO_TARGETS);
  const satellites = useRunningWork(client, props.workKey);
  const voice = useStageVoice();
  const waiting = useStageWaiting();
  const { diameter, room } = useWindowFit(chatOpen, props.hero);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const [orb, setOrb] = useState<HTMLDivElement | null>(null);
  const [startSlot, setStartSlot] = useState<HTMLDivElement | null>(null);
  const [endSlot, setEndSlot] = useState<HTMLDivElement | null>(null);
  const [headlineSlot, setHeadlineSlot] = useState<HTMLDivElement | null>(null);
  const [agentsSlot, setAgentsSlot] = useState<HTMLDivElement | null>(null);
  const pointer = useRef<HTMLElement | null>(shell);
  pointer.current = shell;
  const chatButton = useRef<HTMLButtonElement>(null);
  const opener = useRef<Element | null>(null);
  const wasOpen = useRef(false);

  const openChat = useCallback((): void => {
    opener.current = document.activeElement;
    setChatOpen(true);
  }, []);
  const closeChat = useCallback((): void => setChatOpen(false), []);

  // Marked on the shell for the layout rules, and on the root for the palette, which the whole page is drawn in.
  const said = t("stage.said");
  const asked = t("stage.asked");
  useLayoutEffect(() => {
    installStageLayout();
    shell.dataset.experience = "stage";
    document.documentElement.dataset.ccExperience = "stage";
    shell.style.setProperty("--cc-stage-said", JSON.stringify(said));
    shell.style.setProperty("--cc-stage-asked", JSON.stringify(asked));
    const stopPalette = followStagePalette(() => loadShell(client).then((preferences) => preferences.codeFontChosen));
    return () => {
      stopPalette();
      delete shell.dataset.experience;
      delete document.documentElement.dataset.ccExperience;
      shell.style.removeProperty("--cc-stage-said");
      shell.style.removeProperty("--cc-stage-asked");
    };
  }, [asked, client, said, shell]);

  // Cards stay in the transcript while the canvas covers the stage, or pinned widgets already stand beside the chat.
  // A card that waits for the person stays there too while an open view takes the stage's place for it.
  const lift = room && !targets.canvasOpen && !(chatOpen && targets.pinned) && !(waiting && !chatOpen && targets.openView);
  // Waiting and not beside the Orb: the card is given the room, and the rest of the stage keeps what it leaves.
  const held = waiting && !lift;
  useLayoutEffect(() => {
    shell.dataset.stageChat = chatOpen ? "open" : "closed";
    if (held) shell.dataset.stageCard = "true";
    else delete shell.dataset.stageCard;
    showStageView({ active: true, chatOpen, lift });
  }, [chatOpen, held, lift, shell]);
  useLayoutEffect(() => {
    if (statusOpen) shell.dataset.stageStatus = "open";
    else delete shell.dataset.stageStatus;
  }, [shell, statusOpen]);
  useLayoutEffect(
    () => () => {
      delete shell.dataset.stageStatus;
      delete shell.dataset.stageChat;
      delete shell.dataset.stageCard;
      showStageView({ active: false, chatOpen: false, lift: false });
    },
    [shell],
  );
  useLayoutEffect(() => {
    showStageSlots({ start: startSlot, end: endSlot, headline: headlineSlot, openChat });
  }, [endSlot, headlineSlot, openChat, startSlot]);
  useLayoutEffect(() => () => showStageSlots(undefined), []);

  // The header's slots, the composer and the voice bar are drawn by the conversation; they are looked for after every render.
  useLayoutEffect(() => {
    const next: Targets = {
      status: shell.querySelector('[data-stage-slot="status"]'),
      context: shell.querySelector('[data-stage-slot="context"]'),
      model: shell.querySelector('[data-stage-slot="start"]'),
      theme: shell.querySelector('[data-stage-slot="theme"]'),
      chat: shell.querySelector('[data-stage-slot="end"]'),
      composer: shell.querySelector(".cc-composer-shell"),
      voiceBar: shell.querySelector('.cc-voice-scrim[data-voice-collapsed="true"] .cc-voice-controls'),
      canvasOpen: shell.hasAttribute("data-canvas-open"),
      pinned: shell.querySelector(".cc-body > :is(.cc-pins, .cc-pin-expanded)") !== null,
      openView: shell.querySelector(".cc-body > .cc-pin-expanded :is(.cc-widget-frame, [data-dashboard-host])") !== null,
    };
    setTargets((current) => ((Object.keys(next) as (keyof Targets)[]).every((key) => current[key] === next[key]) ? current : next));
  });

  // How much of the foot of the window the voice bar takes, for the conversation to end above it.
  const voiceControls = targets.voiceBar;
  useLayoutEffect(() => {
    const bar = voiceControls?.closest<HTMLElement>(".cc-voice");
    if (bar === null || bar === undefined) return undefined;
    const measure = (): void => shell.style.setProperty("--cc-stage-voice-room", `${String(Math.ceil(window.innerHeight - bar.getBoundingClientRect().top))}px`);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(bar);
    window.addEventListener("resize", measure);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", measure);
      shell.style.removeProperty("--cc-stage-voice-room");
    };
  }, [shell, voiceControls]);

  // Focus goes into the drawer with it, and back to where it was opened from when it closes.
  useEffect(() => {
    if (chatOpen) {
      wasOpen.current = true;
      const frame = requestAnimationFrame(() => composerInput.current?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(frame);
    }
    if (!wasOpen.current) return undefined;
    wasOpen.current = false;
    const from = opener.current;
    const target = from instanceof HTMLElement && from.isConnected && from !== document.body ? from : chatButton.current;
    target?.focus({ preventScroll: true });
    return undefined;
  }, [chatOpen, composerInput, shell]);

  // The drawer opens on the newest message, also when the history arrives after it opened.
  const written = props.messages.length > 0;
  useEffect(() => {
    const scroller = chatOpen && written ? shell.querySelector<HTMLElement>(".cc-scroll") : null;
    return scroller === null ? undefined : holdTranscriptEnd(scroller);
  }, [chatOpen, written, shell]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      const from = event.target instanceof Element ? event.target : null;
      // A dialog over the stage keeps its own keys and its focus.
      if (from?.closest('[role="dialog"]') != null) return;
      if (event.key === "Escape") {
        if (chatOpen && (from === document.body || from?.closest(".cc-scroll, .cc-composer-wrap, .cc-onstage-chat-head") != null)) {
          event.preventDefault();
          closeChat();
        }
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === "j") {
        event.preventDefault();
        if (chatOpen) closeChat();
        else openChat();
      } else if (key === "k") {
        event.preventDefault();
        composerInput.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [chatOpen, closeChat, composerInput, openChat]);

  const offline = connection !== "ready" && connection !== "connecting";
  const orbState = auraState({ offline, voice, listening, working, running: satellites.length });
  const talkLabel = voice === undefined ? t("stage.orb.talk") : t("stage.orb.voice");
  const canvasSize = Math.round(diameter / ORB_RADIUS);
  const apple = applePlatform();
  const dark = props.resolvedTheme === "dark";

  const stopButton = (focusAfter: boolean): ReactElement => (
    <button
      type="button"
      className="cc-onstage-stop"
      data-stage-stop="true"
      aria-label={t("stage.stop.label")}
      disabled={!working}
      onClick={() => {
        props.onStop();
        if (focusAfter) composerInput.current?.focus();
      }}
    >
      <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true">
        <rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      </svg>
      {t("stage.stop")}
    </button>
  );

  return (
    <>
      <div className="cc-onstage-top" data-stage-top="true" ref={setFrame}>
        <div className="cc-onstage-core">
          <div ref={setOrb} className="cc-onstage-orb" style={{ width: diameter, height: diameter } satisfies CSSProperties}>
            <OrbAura state={orbState} satellites={satellites}>
              <Orb
                size={canvasSize}
                layoutScale={canvasSize}
                radius={ORB_RADIUS}
                label=""
                maxPixelRatio={1.25}
                pointerTarget={pointer}
                {...(props.orbProfile === undefined ? {} : { profile: props.orbProfile })}
              />
            </OrbAura>
            <button type="button" className="cc-onstage-talk" data-stage-talk="true" aria-label={talkLabel} title={talkLabel} onClick={voice === undefined ? props.onTalk : voice.expand} />
          </div>
          <p className="cc-onstage-status" role="status" data-stage-status={orbState}>
            {offline ? t("stage.orb.offline") : working ? t("stage.orb.working") : ""}
          </p>
          {voice?.hearing !== undefined && (
            <p className="cc-onstage-hearing" data-stage-hearing="true">
              “{voice.hearing}”
            </p>
          )}
          <div ref={setAgentsSlot} />
        </div>
        <div className="cc-onstage-headline" ref={setHeadlineSlot} />
        <section className="cc-onstage-results" aria-label={t("stage.results")} aria-live="polite" aria-relevant="additions">
          <div className="cc-onstage-side" data-side="start" ref={setStartSlot} />
          <div className="cc-onstage-side" data-side="end" ref={setEndSlot} />
        </section>
        {!chatOpen && lift && <StageLinks frame={frame} orb={orb} />}
      </div>
      <StageAgents
        client={client}
        refreshKey={props.workKey}
        conversationId={props.conversationId}
        slots={{ start: startSlot, end: endSlot, center: agentsSlot }}
        lift={lift}
        onOpen={props.onOpenAgents}
        onManage={props.onManageAgents}
        composerInput={composerInput}
      />

      {chatOpen && (
        <div className="cc-onstage-chat-head" data-stage-chat-head="true">
          <div>
            <h2>{t("stage.chat")}</h2>
            <p>{t("stage.chat.subtitle")}</p>
          </div>
          <button type="button" className="cc-icon-btn" data-stage-chat-close="true" aria-label={t("stage.chat.close")} title={t("stage.chat.close")} onClick={closeChat}>
            <svg className="cc-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      )}

      {!chatOpen && targets.status !== null &&
        createPortal(
          <button type="button" className="cc-onstage-details" data-stage-details="true" aria-expanded={statusOpen} onClick={() => setStatusOpen((shown) => !shown)}>
            {t("stage.details")}
            <svg className="cc-icon" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 10l5 5 5-5" />
            </svg>
          </button>,
          targets.status,
        )}
      {targets.context !== null &&
        createPortal(
          <ProjectPill client={client} references={props.references} messages={props.messages} onChosen={() => composerInput.current?.focus()} />,
          targets.context,
        )}
      {targets.model !== null && props.model !== undefined &&
        createPortal(
          <button
            type="button"
            className="cc-onstage-model"
            data-stage-model="true"
            aria-label={t("stage.model").replace("{model}", props.model)}
            title={t("stage.model").replace("{model}", props.model)}
            aria-keyshortcuts={props.modelShortcut === undefined ? undefined : apple ? "Meta+]" : "Control+]"}
            onClick={props.onOpenModel}
          >
            <span>{props.model}</span>
            {props.modelShortcut !== undefined && <kbd aria-hidden="true">{props.modelShortcut}</kbd>}
            <svg className="cc-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 10l5 5 5-5" />
            </svg>
          </button>,
          targets.model,
        )}
      {targets.theme !== null &&
        createPortal(
          <>
          <button
            type="button"
            className="cc-icon-btn"
            data-stage-library="true"
            aria-label={t("stage.library")}
            title={t("stage.library")}
            onClick={props.onOpenLibrary}
          >
            <svg className="cc-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="4" y="4" width="7" height="7" rx="1.5" />
              <rect x="13" y="4" width="7" height="7" rx="1.5" />
              <rect x="4" y="13" width="7" height="7" rx="1.5" />
              <rect x="13" y="13" width="7" height="7" rx="1.5" />
            </svg>
          </button>
          <button
            type="button"
            className="cc-icon-btn"
            data-stage-theme="true"
            aria-label={dark ? t("stage.theme.toLight") : t("stage.theme.toDark")}
            title={dark ? t("stage.theme.toLight") : t("stage.theme.toDark")}
            onClick={() => props.onToggleScheme(dark ? "light" : "dark")}
          >
            <svg className="cc-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              {dark ? (
                <>
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
                </>
              ) : (
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
              )}
            </svg>
          </button>
          </>,
          targets.theme,
        )}
      {targets.chat !== null &&
        createPortal(
          <button
            type="button"
            ref={chatButton}
            className="cc-onstage-chat"
            data-stage-chat-toggle="true"
            aria-expanded={chatOpen}
            aria-keyshortcuts={apple ? "Meta+J" : "Control+J"}
            onClick={() => (chatOpen ? closeChat() : openChat())}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z" />
            </svg>
            {t("stage.chat")}
            <kbd aria-hidden="true">{apple ? "⌘J" : "Ctrl J"}</kbd>
          </button>,
          targets.chat,
        )}
      {!chatOpen && targets.composer !== null &&
        createPortal(
          <>
            <span className="cc-onstage-kbd" aria-hidden="true">
              {apple ? "⌘K" : "Ctrl K"}
            </span>
            <span className="cc-onstage-divider" aria-hidden="true" />
            {stopButton(true)}
          </>,
          targets.composer,
        )}
      {targets.voiceBar !== null && createPortal(stopButton(false), targets.voiceBar)}
    </>
  );
}
