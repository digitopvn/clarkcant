import { useEffect, useState, type ReactElement } from "react";

import {
  CODING_AGENT_POSTURE_PREFERENCE, DEFAULT_CODING_AGENT_POSTURE, codingAgentPostureSchema,
  type CodingAgentPosture, type CodingAgentStatus,
} from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { useT } from "../i18n/locale-context.tsx";
import { InlineStatus, SegmentedControl, SettingsRow } from "./controls/primitives.tsx";
import type { PreferencesHandle } from "./controls/use-preferences.ts";

type Found = readonly CodingAgentStatus[] | "loading" | "failed";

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
      ({ agents }) => { if (!controller.signal.aborted) setFound(agents); },
      () => { if (!controller.signal.aborted) setFound("failed"); },
    );
    return () => { controller.abort(); };
  }, [client]);
  return <CodingAgentSettingsView prefs={prefs} found={found} />;
}

export function CodingAgentSettingsView({ prefs, found }: { prefs: PreferencesHandle; found: Found }): ReactElement {
  const t = useT();
  const stored = prefs.preference(CODING_AGENT_POSTURE_PREFERENCE);
  const posture = codingAgentPostureSchema.safeParse(stored?.value).data ?? DEFAULT_CODING_AGENT_POSTURE;
  return (
    <section className="cc-panel-section" data-coding-agents={typeof found === "string" ? found : "found"}>
      <h3>{t("settings.control.agents.heading")}</h3>
      <p className="cc-panel-note">{t("settings.control.agents.intro")}</p>
      {typeof found === "string" ? (
        <p className="cc-panel-note" role="status">{t(`settings.control.agents.${found}`)}</p>
      ) : (
        found.map(({ descriptor, state }) => (
          <SettingsRow key={descriptor.runtimeId} label={descriptor.displayName}>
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
            options={[
              {
                value: "restricted",
                label: t("settings.control.agents.posture.restricted.label"),
                note: t("settings.control.agents.posture.restricted.note"),
              },
              {
                value: "full-access",
                label: t("settings.control.agents.posture.full.label"),
                note: t("settings.control.agents.posture.full.note"),
              },
            ]}
            value={posture}
            pending={prefs.pending === CODING_AGENT_POSTURE_PREFERENCE}
            onChange={(value) => { prefs.write(CODING_AGENT_POSTURE_PREFERENCE, value); }}
          />
        </SettingsRow>
      )}
      <InlineStatus status={prefs.status} forKey={CODING_AGENT_POSTURE_PREFERENCE} />
    </section>
  );
}
