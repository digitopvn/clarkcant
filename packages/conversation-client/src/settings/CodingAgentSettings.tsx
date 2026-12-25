import { useEffect, useState, type ReactElement } from "react";

import {
  CODING_AGENT_POSTURE_PREFERENCE, codingAgentPostureOf, codingAgentPostureSchema,
  type CodingAgentHeld, type CodingAgentPosture, type CodingAgentsResponse,
} from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import type { MessageKey } from "../i18n/messages.ts";
import { InlineStatus, SegmentedControl, SettingsRow } from "./controls/primitives.tsx";
import type { PreferencesHandle } from "./controls/use-preferences.ts";

type Found = Pick<CodingAgentsResponse, "agents" | "isolation"> | "loading" | "failed";

/**
 * The coding agents installed on this machine, and how much one may touch when the person hands it work.
 *
 * What was found is read from the node each time the tab opens, never kept: an agent installed or signed in to since
 * then shows as it is now. The choice below it is stored even while none is installed, and only from this screen.
 */
export function CodingAgentSettings({ prefs, client }: { prefs: PreferencesHandle; client: Pick<GatewayClient, "codingAgents"> }): ReactElement {
  const [found, setFound] = useState<Found>("loading");
  useEffect(() => {
    const controller = new AbortController();
    client.codingAgents(controller.signal).then(
      (answer) => { if (!controller.signal.aborted) setFound(answer); },
      () => { if (!controller.signal.aborted) setFound("failed"); },
    );
    return () => { controller.abort(); };
  }, [client]);
  return <CodingAgentSettingsView prefs={prefs} found={found} />;
}

/** What this machine keeps one agent to, as one of the sentences the person reads. */
function heldAs({ restricted, ownCopy, linkedSettings, needsHold }: CodingAgentHeld): MessageKey {
  if (restricted && ownCopy) return "settings.control.agents.held.all";
  if (ownCopy) return "settings.control.agents.held.free";
  // With no limits of its own, one that cannot be held is started by full access only.
  if (needsHold === true) return linkedSettings === undefined ? "settings.control.agents.held.full-only" : "settings.control.agents.held.full-only-linked";
  return restricted && linkedSettings !== undefined ? "settings.control.agents.held.limited" : "settings.control.agents.held.none";
}

export function CodingAgentSettingsView({ prefs, found }: { prefs: PreferencesHandle; found: Found }): ReactElement {
  const t = useT();
  const stored = prefs.preference(CODING_AGENT_POSTURE_PREFERENCE);
  const posture = codingAgentPostureOf(stored?.value);
  // Why an agent cannot be kept in its copy here. While that is still being read, nothing is said about it.
  const gap = typeof found === "string" ? (found === "failed" ? "unknown" : undefined) : found.isolation.available ? undefined : found.isolation.gap;
  const mayWorkFreely = typeof found !== "string" && found.isolation.available;
  return (
    <section className="cc-panel-section" data-coding-agents={typeof found === "string" ? found : "found"}>
      <h3>{t("settings.control.agents.heading")}</h3>
      <p className="cc-panel-note">{t("settings.control.agents.intro")}</p>
      {typeof found === "string" ? (
        <p className="cc-panel-note" role="status">{t(`settings.control.agents.${found}`)}</p>
      ) : (
        found.agents.map(({ descriptor, state, held }) => (
          <SettingsRow key={descriptor.runtimeId} label={descriptor.displayName} {...(held === undefined ? {} : { description: fillMessage(t(heldAs(held)), { names: held.linkedSettings?.join(", ") ?? "" }) })}>
            <span className="cc-setting-desc" data-coding-agent={descriptor.runtimeId} data-coding-agent-state={state}>
              {t(`settings.control.agents.state.${state}`)}
              {descriptor.runtimeVersion === undefined ? null : ` · ${descriptor.runtimeVersion}`}
            </span>
          </SettingsRow>
        ))
      )}
      {/* Until the node has said what is stored, no choice is shown as if it were in force. */}
      {stored === undefined ? null : (
        <SettingsRow label={t("settings.control.agents.posture.label")}>
          <SegmentedControl<CodingAgentPosture>
            name="coding-agent-posture"
            label={t("settings.control.agents.posture.label")}
            options={codingAgentPostureSchema.options.map((value) => ({
              value, label: t(`settings.control.agents.posture.${value}.label`), disabled: value === "own-copy" && !mayWorkFreely,
            }))}
            value={posture}
            pending={prefs.pending === CODING_AGENT_POSTURE_PREFERENCE}
            onChange={(value) => { prefs.write(CODING_AGENT_POSTURE_PREFERENCE, value); }}
          />
        </SettingsRow>
      )}
      <InlineStatus status={prefs.status} forKey={CODING_AGENT_POSTURE_PREFERENCE} />
      {gap === undefined ? null : (
        <p className="cc-panel-note" role="status" data-agent-not-held={gap}>
          {t(`settings.control.agents.notHeld.${gap}`)}
          {stored !== undefined && posture === "own-copy" ? ` ${t("settings.control.agents.notHeld.chosen")}` : null}
        </p>
      )}
      {/* What every choice lets an agent reach, read before one is made and not only after. */}
      {codingAgentPostureSchema.options.map((value) => (
        <p key={value} className="cc-panel-note" data-agent-reach={value}>
          <strong>{t(`settings.control.agents.posture.${value}.label`)}.</strong> {t(`settings.control.agents.posture.${value}.note`)}
        </p>
      ))}
      <p className="cc-panel-note">{t("settings.control.agents.posture.applies")}</p>
    </section>
  );
}
