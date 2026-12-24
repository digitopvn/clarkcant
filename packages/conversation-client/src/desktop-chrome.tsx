import { type ReactElement, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";

import {
  desktopBridge,
  hasCloseControl,
  hasDesktopChrome,
  hasWindowControls,
  readShellWindow,
  requestClose,
  requestFullScreen,
  requestMinimize,
  requestWindowMode,
  subscribeWindowState,
  type WindowMode,
} from "./desktop-compact.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";
import { Orb } from "./Orb.tsx";
import type { ResolvedOrbProfile } from "./orb-profile.ts";

/**
 * The window's own chrome, for a window that has none.
 *
 * The desktop window is frameless, so dragging and the controls a title bar would carry have to live in the
 * document. It renders nothing at all in a browser, which is the point: the same client is served to both, and
 * a browser must not grow a window strip it cannot honour.
 *
 * Everything it shows is what the shell last reported, never the last thing that was asked: the mode and the pin
 * come from the shell's answers (and from the window itself on mount, so a reload does not reset them), and full
 * screen from the window's own events, so a change the OS made shows here too.
 */
export function useDesktopWindow() {
  const desktop = useMemo(() => hasDesktopChrome(), []);
  // Only when the shell has both verbs: a button an older shell cannot honour would be a fake control.
  const controls = useMemo(() => hasWindowControls(), []);
  const closable = useMemo(() => hasCloseControl(), []);
  const [mode, setMode] = useState<WindowMode>();
  // A voice socket may have opened before a mode change. Its callbacks need the latest shell report.
  const currentMode = useRef<WindowMode>(undefined);
  const [pinned, setPinned] = useState<boolean>();
  const revision = useRef(0);
  // Unknown until the shell answers: under native Wayland it says the window cannot be kept on top, and a pin drawn
  // before that answer would flash a control that cannot work. A shell that does not describe its window can pin.
  const [pinnable, setPinnable] = useState<boolean | undefined>(undefined);
  const [fullScreen, setFullScreen] = useState<boolean>();
  // What the shell last refused, so a refusal is visible rather than silent.
  const [problem, setProblem] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!desktop) return undefined;
    // The strip takes the top of the window, so the layout moves down for it rather than sitting underneath it.
    document.documentElement.dataset.windowChrome = "true";
    let cancelled = false;
    // A startup snapshot may arrive after a button press or a push from the window.
    const unsubscribe = subscribeWindowState((state) => {
      setFullScreen(state.fullScreen);
      if (state.mode !== undefined) {
        revision.current += 1;
        currentMode.current = state.mode;
        setMode(state.mode);
        setProblem(undefined);
      }
    });
    void readShellWindow().then((current) => {
      if (cancelled) return;
      if (current === undefined) {
        setPinnable(true);
        return;
      }
      currentMode.current ??= current.mode;
      setMode(currentMode.current);
      setPinned((known) => known ?? current.alwaysOnTop);
      setPinnable(current.pinnable);
      setFullScreen((known) => known ?? current.fullScreen);
    });
    return () => {
      cancelled = true;
      unsubscribe();
      delete document.documentElement.dataset.windowChrome;
    };
  }, [desktop]);

  const ask = useCallback(async (action: Parameters<typeof requestWindowMode>[0]) => {
    const request = ++revision.current;
    const next = await requestWindowMode(action);
    if (request !== revision.current) return next;
    setProblem(next.ok ? undefined : next.refused);
    if (next.ok) {
      currentMode.current = next.mode;
      setMode(next.mode);
      setPinned(next.alwaysOnTop);
      // Leaving the voice bar or entering it takes the window out of full screen in the shell.
      if (action.type !== "set-always-on-top") setFullScreen(false);
    }
    return next;
  }, []);

  const minimize = useCallback(() => {
    void requestMinimize().then((next) => setProblem(next.ok ? undefined : next.refused));
  }, []);

  const toggleFullScreen = useCallback((value: boolean) => {
    void requestFullScreen(value).then((next) => {
      if (next.ok) setFullScreen(next.fullScreen);
      setProblem(next.ok ? undefined : next.refused);
    });
  }, []);

  const close = useCallback(() => {
    void requestClose().then((next) => setProblem(next.ok ? undefined : next.refused));
  }, []);

  return {
    desktop, controls, closable, mode, currentMode, pinned: pinned ?? false, pinnable, fullScreen: fullScreen ?? false,
    collapsed: mode === "compact" || mode === "orb", problem, ask, minimize, toggleFullScreen, close,
  };
}

interface RecoveryNotice {
  message: string;
  dismiss(): void;
}

/** The standalone strip used before the conversation mounts, including during onboarding. */
export function DesktopChrome({ recovery }: { recovery?: RecoveryNotice | undefined } = {}): ReactElement {
  const windowState = useDesktopWindow();
  const shrink = useRef<HTMLButtonElement>(null);
  const wasCollapsed = useRef(false);
  useEffect(() => {
    if (wasCollapsed.current && !windowState.collapsed) shrink.current?.focus();
    wasCollapsed.current = windowState.collapsed;
  }, [windowState.collapsed]);
  return <DesktopControls windowState={windowState} shrinkRef={shrink} recovery={recovery} />;
}

export function DesktopControls({ windowState, orbProfile, voiceOpen, trayItems = 0, shrinkRef, settingsButton, notice, recovery }: {
  shrinkRef?: React.Ref<HTMLButtonElement>;
  windowState: ReturnType<typeof useDesktopWindow>;
  orbProfile?: ResolvedOrbProfile | undefined;
  voiceOpen?: boolean;
  /** How many things the context tray holds, which nothing else in the small window shows. */
  trayItems?: number;
  settingsButton?: ReactElement;
  notice?: string | undefined;
  recovery?: RecoveryNotice | undefined;
}): ReactElement | null {
  const t = useT();
  const countId = useId();
  const { desktop, controls, closable, mode, pinned, pinnable, fullScreen, collapsed, problem, ask, minimize, toggleFullScreen, close } = windowState;
  useEffect(() => {
    if (!collapsed) recovery?.dismiss();
  }, [collapsed, recovery]);
  if (!desktop) return null;
  if (collapsed) {
    const alert = recovery?.message ?? problem ?? notice;
    // The voice overlay has its own restore button and local controls for the running session.
    return (
      <div className="cc-desktop-collapsed" data-desktop-mode={mode}>
        {!voiceOpen && (
          <button
            type="button" autoFocus data-desktop-expand="true"
            aria-label={t("shell.desktop.expandAria")} title={t("shell.desktop.expandTitle")} aria-describedby={countId}
            onClick={() => ask({ type: "expand" })}
          >
            <Orb size={mode === "orb" ? 124 : 46} className="cc-orb" label=""
              {...(orbProfile === undefined ? {} : { profile: orbProfile })} />
          </button>
        )}
        {/* The bar of a running session says the same in its own line. Kept in place, so a change is read out. */}
        {!voiceOpen && (
          <span id={countId} className="cc-desktop-tray-count" role="status" data-desktop-tray-count={trayItems}>
            {trayItems > 0 && <><span className="cc-sr-only">{t("tray.title")}: </span>{fillMessage(t(trayItems === 1 ? "tray.countOne" : "tray.count"), { count: trayItems })}</>}
          </span>
        )}
        {!voiceOpen && mode === "orb" && settingsButton}
        {alert && <span role="alert" data-recovery={recovery ? true : undefined}>{alert}</span>}
      </div>
    );
  }

  const showOrb = !voiceOpen && desktopBridge()?.setWindowMode !== undefined;
  return (
    <div className="cc-desktop-chrome" data-desktop-chrome="true">
      {/* The strip is the drag handle: a frameless window has nowhere else to be dragged by. */}
      <div className="cc-desktop-drag" aria-hidden="true" />
      {problem !== undefined && <span className="cc-desktop-problem">{problem}</span>}
      {fullScreen && (
        <span className="cc-desktop-mode" data-desktop-mode="fullscreen">
          {t("shell.desktop.modeFullScreen")}
        </span>
      )}
      <div className="cc-desktop-controls">
        {/*
          No pin where the desktop cannot keep a window on top: a toggle that can only be refused is a fake control.
          While the shell has not said yet, an invisible, unfocusable slot holds the pin's place so the strip does not
          jump when it appears, and keyboard focus never lands on something that may vanish.
        */}
        {pinnable === undefined && <span className="cc-desktop-button" data-desktop-pin-pending="true" aria-hidden="true" />}
        {pinnable === true && (
          <button
            type="button"
            className="cc-desktop-button"
            data-desktop-pin="true"
            data-pinned={pinned ? "true" : "false"}
            aria-pressed={pinned}
            aria-label={t("shell.desktop.pinAria")}
            title={t("shell.desktop.pinTitle")}
            onClick={() => ask({ type: "set-always-on-top", value: !pinned })}
          >
            <ChromeIcon name="pin" />
          </button>
        )}
        <button
          type="button"
          className="cc-desktop-button"
          ref={shrinkRef}
          data-desktop-compact="true"
          aria-label={t(showOrb ? "shell.desktop.orbAria" : "shell.desktop.compactAria")}
          title={t(showOrb ? "shell.desktop.orbTitle" : "shell.desktop.compactTitle")}
          onClick={() => ask({ type: showOrb ? "enter-orb" : "enter-compact" })}
        >
          <ChromeIcon name={showOrb ? "orb" : "bar"} />
        </button>
        <span className="cc-desktop-separator" aria-hidden="true" />
        {controls && (
          <>
            <button
              type="button"
              className="cc-desktop-button"
              data-desktop-minimize="true"
              aria-label={t("shell.desktop.minimizeAria")}
              title={t("shell.desktop.minimizeTitle")}
              onClick={minimize}
            >
              <ChromeIcon name="minimize" />
            </button>
            <button
              type="button"
              className="cc-desktop-button"
              data-desktop-fullscreen="true"
              data-fullscreen={fullScreen ? "true" : "false"}
              aria-pressed={fullScreen}
              aria-label={t(fullScreen ? "shell.desktop.exitFullScreenAria" : "shell.desktop.fullScreenAria")}
              title={t(fullScreen ? "shell.desktop.exitFullScreenTitle" : "shell.desktop.fullScreenTitle")}
              onClick={() => toggleFullScreen(!fullScreen)}
            >
              <ChromeIcon name={fullScreen ? "restore" : "maximize"} />
            </button>
          </>
        )}
        {closable && (
          <button
            type="button"
            className="cc-desktop-button"
            data-desktop-close="true"
            aria-label={t("shell.desktop.closeAria")}
            title={t("shell.desktop.closeTitle")}
            onClick={close}
          >
            <ChromeIcon name="close" />
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The controls' glyphs, drawn rather than typed: the text glyphs they replaced rendered at different sizes and
 * baselines per font, which is most of why the strip looked unfinished. `currentColor` so they follow the theme.
 */
function ChromeIcon({ name }: { name: "pin" | "bar" | "orb" | "minimize" | "maximize" | "restore" | "close" }): ReactElement {
  const paths: Record<typeof name, ReactElement> = {
    close: <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />,
    pin: <path d="M6 2.5h4M7 2.5v4L5 9h6L9 6.5v-4M8 9v4.5" />,
    bar: <rect x="2.5" y="9.5" width="11" height="4" rx="2" />,
    orb: <circle cx="8" cy="8" r="4.5" />,
    minimize: <path d="M3.5 8h9" />,
    maximize: <rect x="3.5" y="3.5" width="9" height="9" rx="1.5" />,
    restore: (
      <>
        <rect x="3" y="5.5" width="7.5" height="7.5" rx="1.5" />
        <path d="M5.5 5.5V4.5A1.5 1.5 0 0 1 7 3h4.5A1.5 1.5 0 0 1 13 4.5V9a1.5 1.5 0 0 1-1.5 1.5h-1" />
      </>
    ),
  };
  return (
    <svg
      className="cc-desktop-icon"
      viewBox="0 0 16 16"
      width="14"
      height="14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
