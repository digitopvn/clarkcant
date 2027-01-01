import { useState, type ReactElement } from "react";

import type { RegisteredPreference } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { readableInstant } from "../blocks.tsx";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import type { RecentEffectEntry } from "./ControlSettings.tsx";
import type { PreferencesHandle } from "./controls/use-preferences.ts";
import { InlineStatus } from "./controls/primitives.tsx";

/** The effects that reached past what this machine can put back: gone, paid, sent, or changed somewhere else. */
const IRREVERSIBLE: ReadonlySet<string> = new Set(["destructive", "financial", "communication", "external-write"]);

/** The settings whose last change can be put back from here, named as their own controls name them. */
const UNDOABLE: Readonly<Record<string, MessageKey>> = {
  "execution.backgroundLimit": "settings.control.background.label",
  "execution.machineTurns": "settings.control.machineTurns.heading",
  "execution.unisolatedCommands": "settings.safety.undo.isolation",
  "execution.codingAgentPosture": "settings.safety.undo.codingAgents",
  "inbox.notifications": "settings.safety.undo.notifications",
};

export function undoableChanges(preferences: readonly RegisteredPreference[]): RegisteredPreference[] {
  return preferences
    .filter((entry) => Object.hasOwn(UNDOABLE, entry.key) && entry.revision > 0 && !entry.isDefault)
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

export function SafetyControls({
  client,
  prefs,
  recentEffects,
  effectText,
}: {
  client: GatewayClient;
  prefs: PreferencesHandle;
  recentEffects: readonly RecentEffectEntry[];
  effectText: (effect: RecentEffectEntry) => string;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const [stopping, setStopping] = useState(false);
  const [stopStatus, setStopStatus] = useState<MessageKey>();
  const irreversible = recentEffects.filter((effect) => IRREVERSIBLE.has(effect.category));
  const undoable = undoableChanges(prefs.preferences ?? []);

  const stop = (): void => {
    setStopping(true);
    setStopStatus(undefined);
    client
      .emergencyStop()
      .then(() => setStopStatus("settings.safety.stopped"), () => setStopStatus("settings.safety.stopFailed"))
      .finally(() => setStopping(false));
  };

  return (
    <section className="cc-panel-section" data-safety-controls="true">
      <h3>{t("settings.safety.heading")}</h3>
      <p className="cc-panel-note">{t("settings.safety.intro")}</p>
      <div className="cc-panel-row">
        <button type="button" className="cc-chip" data-emergency-stop="true" disabled={stopping} onClick={stop}>
          {t("settings.safety.stop")}
        </button>
      </div>
      {stopStatus === undefined ? null : <p className="cc-panel-note" role="status">{t(stopStatus)}</p>}

      <h4>{t("settings.safety.irreversible.heading")}</h4>
      {irreversible.length === 0 ? (
        <p className="cc-panel-note" data-irreversible="none">{t("settings.safety.irreversible.none")}</p>
      ) : (
        <ul className="cc-effect-list">
          {irreversible.map((effect) => (
            <li key={`${effect.at}-${effect.description}`} data-irreversible-entry="true">
              {effectText(effect)}
              <span className="cc-setting-desc"> · {readableInstant(effect.at, locale)}</span>
            </li>
          ))}
        </ul>
      )}

      <h4>{t("settings.safety.undo.heading")}</h4>
      <p className="cc-panel-note">{t("settings.safety.undo.intro")}</p>
      {undoable.length === 0 ? (
        <p className="cc-panel-note" data-undoable="none">{t("settings.safety.undo.none")}</p>
      ) : (
        <ul className="cc-effect-list">
          {undoable.map((entry) => (
            <li key={entry.key} data-undoable-entry={entry.key}>
              {t(UNDOABLE[entry.key] as MessageKey)}{" "}
              <button
                type="button"
                className="cc-chip"
                disabled={prefs.isPending(entry.key)}
                onClick={() => prefs.undo(entry.key)}
              >
                {t("settings.safety.undo.action")}
              </button>
              <InlineStatus status={prefs.status} forKey={entry.key} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
