import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import { Modal } from "../Modal.tsx";
import type { GatewayClient, RecentEffectAction } from "../api.ts";
import type { ResolvedColorScheme } from "@clarkcant/contracts";
import type { ThemeChoice } from "../theme.ts";
import type { AppearanceState } from "../use-appearance.ts";
import { AiRoutingSettings } from "./AiRoutingSettings.tsx";
import { ControlSettings } from "./ControlSettings.tsx";
import { DesktopContextSettings } from "./DesktopContextSettings.tsx";
import { DeveloperSettings } from "./DeveloperSettings.tsx";
import { DevicesVoiceSettings } from "./DevicesVoiceSettings.tsx";
import { ExperienceSettings } from "./ExperienceSettings.tsx";
import { BackupSettings } from "./BackupSettings.tsx";
import { ChangelogSettings } from "./ChangelogSettings.tsx";
import { ExtensionsSettings } from "./ExtensionsSettings.tsx";
import { MapTilesSettings } from "./MapTilesSettings.tsx";
import { MemorySettings } from "./MemorySettings.tsx";
import { RowMore } from "./controls/RowMore.tsx";
import { usePreferences } from "./controls/use-preferences.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { refusalReason, languageOf } from "../node-view-refusal.ts";

export { SettingsRow, type SettingsRowProps, ToolRow, type ToolRowProps } from "./controls/SettingsRow.tsx";

/**
 * The settings surface.
 *
 * Behind the gear, and it shows what the node actually is: the model it is configured for, the ceiling on a
 * turn, and every capability with its real readiness. Nothing here is a placeholder row waiting for a backend
 * — a settings screen that shows plausible values is worse than an empty one, because it is believed.
 *
 * It is a modal rather than a route for the reason the blueprint gives: seeing a setting should never cost the
 * conversation. A full-page settings route would unmount the timeline to change a theme, and the user would
 * lose the thread they were reading to check a checkbox.
 *
 * The six tabs are the user's own mental model rather than the architecture's:
 *
 *   Experience, AI & Routing, Control, Extensions & Widgets, Devices & Voice, and Developer.
 *
 * They replaced General / Models / Tools / Devices, which named the system's parts. The old structure put the
 * node id, raw pi settings and capability references in tabs a normal user reads, and left no place at all for
 * execution policy or the orb. Each tab now lives in its own file, so the panel is a composition rather than
 * the seven-hundred-line component it had become.
 *
 * A control appears here only when the behaviour behind it exists. Execution policy has a control because
 * `decideExecution` reads it; the orb has controls because the renderer clamps them; density, background
 * routing and the voice picker are declared in the registry and deliberately have none, with the reason shown
 * where a user would look for them. A switch that changes nothing teaches the user that settings are
 * decoration.
 */

const TABS = [
  { id: "experience", labelKey: "settings.tab.experience" },
  // Provider and model together, because choosing one means choosing the other: the second list belongs to
  // the first. Personal instructions land here with the phase that makes them reach the model.
  { id: "ai", labelKey: "settings.tab.ai" },
  { id: "control", labelKey: "settings.tab.control" },
  { id: "extensions", labelKey: "settings.tab.extensions" },
  { id: "devices", labelKey: "settings.tab.devices" },
  // What the node remembers, and the way to remove it. A report like Developer, and placed next to it for the
  // same reason: nothing here is a choice the user is making about behaviour.
  { id: "memory", labelKey: "settings.tab.memory" },
  // Last, and it is the only one whose contents are a report rather than a choice.
  { id: "developer", labelKey: "settings.tab.developer" },
] as const satisfies readonly { id: string; labelKey: MessageKey }[];

type TabId = (typeof TABS)[number]["id"];

interface NodeFacts {
  nodeId: string;
  label: string;
  createdAt: string;
  model: { provider: string; id: string; maxWallClockMs?: number; maxTokens: number } | null;
}

interface ToolFacts {
  ref: string;
  summary: string;
  usable: boolean;
  blockedReason?: string;
}

interface RecentEffect {
  at: string;
  kind: string;
  mode: string;
  category: string;
  description: string;
  action?: RecentEffectAction;
  operationDigest: string;
  because: string;
  origin?: string;
}

export interface SettingsPanelProps {
  open: boolean;
  onClose: () => void;
  client: GatewayClient;
  /** What the user chose, which may be `system`. */
  themeChoice: ThemeChoice;
  /** What is currently shown, which is always `dark` or `light`. */
  resolvedTheme: ResolvedColorScheme;
  onThemeChoice: (choice: ThemeChoice) => void;
  /** The theme being drawn, and the way to re-read it after the person picks another. */
  appearance: AppearanceState;
  /**
   * Called after a write that changes the orb, so the orb on screen follows the control that changed it. Resolves
   * once the orb has re-read the preference, and rejects when it could not.
   */
  onOrbChange?: () => Promise<unknown>;
  /**
   * The resolved key of the orb on screen. When it changes while the panel is open — the agent or a spoken request
   * switched the style — the panel re-reads its preferences, so the selected style is the one being drawn.
   */
  orbProfileKey?: string | undefined;
  /**
   * Called after a write that changes the execution policy, so the shell's `data-policy-mode`
   * (DESIGN.md §4) follows the mode the control just saved, the same way `onOrbChange` does for the orb.
   */
  onPolicyChange?: () => void;
  /** Called after the canvas is turned on or off, so the conversation behind the panel follows at once. */
  onCanvasChange?: () => void;
  /**
   * The tab to show, when something other than the panel chose one.
   *
   * A spoken command names a tab, and the speech path has to land where clicking that tab lands. Without this the
   * command was understood and then quietly ignored, which reads as the microphone not working.
   */
  openAt?: TabId | undefined;
  /**
   * Counts requests to open the list of themes. A new count lands on Experience (through `openAt`) with focus on the
   * theme in use, which is where "mở danh sách chủ đề" - typed, spoken or asked by the agent - has to arrive.
   */
  themeGalleryRequest?: number | undefined;
  /** Keep local microphone controls reachable in the modal's own keyboard loop. */
  voiceHostRef?: ((element: HTMLDivElement | null) => void) | undefined;
  /**
   * Opens the Widget Library. The settings panel closes itself first.
   *
   * `Modal` registers a document-level Escape handler and a Tab trap with no notion of nesting, so a
   * library opened on top of it would be closed by the same Escape and would leave Tab cycling
   * inside the dialog behind it. Making the library the only open dialog is the fix; the cost is
   * that the Browse button no longer exists when focus is returned, which is why the surface takes
   * an explicit fallback.
   */
  onOpenWidgetLibrary?: ((mode: "browse" | "develop", target?: { definitionId?: string }) => void) | undefined;
}

export function SettingsPanel({
  open,
  onClose,
  client,
  themeChoice,
  resolvedTheme,
  onThemeChoice,
  appearance,
  onOrbChange,
  orbProfileKey,
  onPolicyChange,
  onCanvasChange,
  openAt,
  themeGalleryRequest,
  voiceHostRef,
  onOpenWidgetLibrary,
}: SettingsPanelProps): ReactElement | null {
  const [facts, setFacts] = useState<NodeFacts | undefined>(undefined);
  const [tools, setTools] = useState<ToolFacts[] | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [effects, setEffects] = useState<readonly RecentEffect[]>([]);
  const [effectsProblem, setEffectsProblem] = useState<string | undefined>(undefined);
  const [tab, setTab] = useState<TabId>(openAt ?? "experience");

  const t = useT();
  const prefs = usePreferences(client, open);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const [node, capabilities] = await Promise.all([client.node(), client.capabilities()]);
        if (cancelled) return;
        setFacts(node);
        setTools(capabilities.capabilities);
        setProblem(undefined);
      } catch (cause) {
        if (cancelled) return;
        // Reported rather than left blank: an empty settings screen and an unreachable node look identical,
        // and only one of them is a problem the user can act on. The raw error already carries whatever
        // language the failure spoke in, so it is not translated here.
        setProblem(refusalReason(cause));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [open, client]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void client
      .activity()
      .then((answer) => {
        if (!cancelled) {
          setEffects(answer.effects);
          setEffectsProblem(undefined);
        }
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        // A different failure from the node read above, and reported in the section it belongs to: an empty
        // audit list and an unreadable one mean different things.
        setEffectsProblem(cause instanceof Error ? refusalReason(cause, languageOf(t)) : t("settings.panel.effectsReadFailed"));
      });
    return () => {
      cancelled = true;
    };
  }, [open, client]);

  /*
   * Opened on the tab a command named, and on Experience otherwise - and on Experience each time it is opened by
   * hand. Remembering the last tab sounds helpful and is not: someone who opened Developer once to check a node id
   * would land there every time they wanted the theme.
   *
   * This is one effect rather than two. It was two, and the second reset to Experience whenever the panel opened,
   * so a spoken "doi sang tab cong cu" set the named tab and then had it overwritten in the same commit - the
   * command was understood and quietly ignored, which reads as the microphone not working. The decision, the
   * schema, the executor and the host were all correct; the loss was here.
   */
  // A new request for the list of themes lands on Experience again, even when Settings was already open elsewhere.
  useEffect(() => {
    if (!open) return;
    setTab(openAt ?? "experience");
  }, [open, openAt, themeGalleryRequest]);

  /*
   * Keep the selected tab in view.
   *
   * On a narrow window the strip scrolls sideways rather than wrapping, so a tab chosen from the keyboard (or opened
   * at by `openAt`) can sit past the edge. Scrolling it in is what keeps the selection visible without a scrollbar.
   */
  useEffect(() => {
    if (!open) return;
    const selected = document.getElementById(`cc-tab-${tab}`);
    // A tab opens at its top. The dialog keeps one scroll position for every tab, so without this a tab chosen after
    // reading to the bottom of another one opened partway down, under whatever happened to be at that depth.
    const body = selected?.closest(".cc-modal-body");
    if (body !== null && body !== undefined) body.scrollTop = 0;
    selected?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [open, tab]);

  const orbChanged = useCallback(() => {
    onOrbChange?.().catch(() => {
      // The control's own write was accepted and is reported beside it. Only the orb elsewhere on screen could not
      // re-read it; that orb keeps drawing the profile it already showed, and the next successful read corrects it.
    });
  }, [onOrbChange]);

  /*
   * The orb changed without this panel writing it: the agent, or a spoken request, switched the style while the
   * panel was open. Re-read, so the selected style is the one on screen rather than the one the panel opened on.
   * Compared with the previous key rather than run on every render, so opening the panel does not read twice.
   */
  const answeredThemeGallery = useRef(0);
  const seenOrbKey = useRef(orbProfileKey);
  useEffect(() => {
    if (seenOrbKey.current === orbProfileKey) return;
    seenOrbKey.current = orbProfileKey;
    if (open) prefs.reload();
    // `prefs.reload` is a fresh closure each render and would re-run this every time; the key is the trigger.
  }, [orbProfileKey, open]);

  if (!open) return null;

  const nodeStatus = (): string => {
    if (problem !== undefined) return t("settings.panel.nodeReadFailed");
    if (facts === undefined) return t("settings.common.loading");
    // A browser that was signed in may be looking at a node on another computer, which is nobody's local runtime.
    return `${facts.label} · ${t(client.isWebSession ? "webAccess.places.signedIn" : "settings.panel.nodeConnected")}`;
  };

  const openWidgetLibrary = (mode: "browse" | "develop", target?: { definitionId?: string }): void => {
    onClose();
    onOpenWidgetLibrary?.(mode, target);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("settings.title")}
      description={t("settings.description")}
      actions={voiceHostRef && <div className="cc-settings-voice" ref={voiceHostRef} />}
      // Narrower than a decision dialog: see the note on the prop. 640 rather than 560 so the seven tab names fit
      // on one line in both languages; at 560 they wrapped to two lines each, which read as fourteen tabs.
      width="640px"
    >
      <div className="cc-tabs" role="tablist" aria-label={t("settings.tabs.group")}>
        <RowMore towards="start" />
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`cc-tab-${entry.id}`}
            className="cc-tab"
            aria-selected={tab === entry.id}
            aria-controls={`cc-tabpanel-${entry.id}`}
            data-selected={tab === entry.id}
            /*
             * Roving tabindex: one stop in the tab order for the whole group, and arrows move within it. The
             * ARIA tabs pattern requires this — a tablist where every tab is separately tabbable makes a
             * keyboard user press Tab six times to get past the settings header.
             */
            tabIndex={tab === entry.id ? 0 : -1}
            onClick={() => setTab(entry.id)}
            onKeyDown={(event) => {
              /*
               * The index comes from the tab this event landed on, not from the selected-tab state.
               *
               * Reading the state made the whole strip depend on when React commits: two arrow presses that
               * arrive inside one commit both read the older index, so the second one moved from the wrong place
               * and focus went to the tab before the one the keyboard user asked for. It was intermittent, which
               * is the worst way to find out - the browser suite failed on one CI run and passed on the next for
               * a tree that was byte-identical to main. The focused tab is what the ARIA pattern moves from, so
               * it is also the correct source.
               */
              const index = TABS.findIndex((candidate) => candidate.id === entry.id);
              const move = (next: number): void => {
                event.preventDefault();
                // Wraps, which is what the pattern asks for and what a user expects at the end of a list.
                const target = TABS[(next + TABS.length) % TABS.length];
                if (target === undefined) return;
                setTab(target.id);
                // Focus follows selection, so the next arrow press starts from where the eye is.
                document.getElementById(`cc-tab-${target.id}`)?.focus();
              };
              if (event.key === "ArrowRight") move(index + 1);
              else if (event.key === "ArrowLeft") move(index - 1);
              // Home and End are part of the pattern, and cheap: they are what a long list needs.
              else if (event.key === "Home") move(0);
              else if (event.key === "End") move(TABS.length - 1);
            }}
          >
            {t(entry.labelKey)}
          </button>
        ))}
        <RowMore towards="end" />
      </div>

      <div
        role="tabpanel"
        id={`cc-tabpanel-${tab}`}
        aria-labelledby={`cc-tab-${tab}`}
        className="cc-tabpanel"
        data-active-tab={tab}
        // Focusable so a keyboard user can move from the tab strip into the panel's content, which is what the
        // pattern expects when the panel does not begin with a focusable control.
        tabIndex={-1}
      >
        {/*
          One error banner for the node read, above whichever tab is open, because it explains why several tabs
          are thin at once. The preference read reports itself inside the tabs that use it.
        */}
        {problem === undefined ? null : (
          <section className="cc-panel-section">
            <h3>{t("settings.panel.nodeReadFailed")}</h3>
            <p className="cc-panel-note" data-settings-error="true">
              {problem}
            </p>
          </section>
        )}
        {prefs.problem === undefined ? null : (
          <section className="cc-panel-section">
            <h3>{t("settings.panel.preferencesReadFailed")}</h3>
            <p className="cc-panel-note" data-settings-preference-error="true">
              {prefs.problem}
            </p>
          </section>
        )}

        {tab === "experience" && (
          <ExperienceSettings
            client={client}
            prefs={prefs}
            appearance={appearance}
            themeChoice={themeChoice}
            resolvedTheme={resolvedTheme}
            onThemeChoice={onThemeChoice}
            onOrbChange={orbChanged}
            onCanvasChange={onCanvasChange}
            themeGalleryRequest={themeGalleryRequest}
            answeredThemeGallery={answeredThemeGallery}
          />
        )}
        {tab === "experience" && <BackupSettings client={client} />}
        {tab === "experience" && <ChangelogSettings client={client} />}
        {tab === "ai" && <AiRoutingSettings client={client} prefs={prefs} facts={facts} />}
        {tab === "control" && (
          <ControlSettings
            prefs={prefs}
            client={client}
            recentEffects={effects}
            recentProblem={effectsProblem}
            {...(onPolicyChange === undefined ? {} : { onPolicyChange })}
          />
        )}
        {tab === "control" && <DesktopContextSettings />}
        {tab === "extensions" && (
          <>
            <ExtensionsSettings client={client} tools={tools} onOpenWidgetLibrary={openWidgetLibrary} />
            <MapTilesSettings client={client} prefs={prefs} />
          </>
        )}
        {tab === "devices" && <DevicesVoiceSettings client={client} prefs={prefs} />}
        {tab === "memory" && <MemorySettings client={client} prefs={prefs} />}
        {tab === "developer" && (
          <DeveloperSettings client={client} facts={facts} onOpenWidgetLibrary={openWidgetLibrary} />
        )}
      </div>

      <footer className="cc-modal-foot">
        <span className="cc-freshness" data-settings-status={problem === undefined ? "ok" : "error"}>
          {nodeStatus()}
        </span>
        <button type="button" className="cc-action cc-modal-done" data-emphasis="primary" onClick={onClose}>
          {t("settings.done")}
        </button>
      </footer>
    </Modal>
  );
}
