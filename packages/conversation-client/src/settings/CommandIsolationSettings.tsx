import { useEffect, useState, type ReactElement } from "react";

import { commandIsolationSchema, type CommandIsolation } from "@clarkcant/contracts";

import type { GatewayClient } from "../api.ts";
import { useT } from "../i18n/locale-context.tsx";
import { InlineStatus, SegmentedControl, SettingsRow } from "./controls/primitives.tsx";
import type { PreferencesHandle } from "./controls/use-preferences.ts";

const UNISOLATED_COMMANDS_KEY = "execution.unisolatedCommands";

/**
 * How far a command can see on the node's machine, and what to do where nothing can hold it.
 *
 * The choice is offered only where it changes something: on a machine that keeps commands inside their project there is
 * nothing to decide, and the section only says so. A node that does not report its state gets no section, rather than a
 * claim this page cannot back.
 */
export function CommandIsolationSettings({ client, prefs }: { client: GatewayClient; prefs: PreferencesHandle }): ReactElement | null {
  const [isolation, setIsolation] = useState<CommandIsolation | undefined>(undefined);
  useEffect(() => {
    let live = true;
    client
      .node()
      .then((node) => {
        const read = commandIsolationSchema.safeParse(node.commandIsolation);
        if (live && read.success) setIsolation(read.data);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [client]);
  return isolation === undefined ? null : <CommandIsolationSection isolation={isolation} prefs={prefs} />;
}

export function CommandIsolationSection({ isolation, prefs }: { isolation: CommandIsolation; prefs: PreferencesHandle }): ReactElement {
  const t = useT();
  return (
    <section className="cc-panel-section" data-command-isolation={isolation.available ? "held" : isolation.gap}>
      <h3>{t("settings.control.isolation.heading")}</h3>
      <p className="cc-panel-note">
        {isolation.available ? t("settings.control.isolation.held") : t(`settings.control.isolation.notHeld.${isolation.gap}`)}
      </p>
      {isolation.available ? null : (
        <SettingsRow label={t("settings.control.isolation.label")}>
          <SegmentedControl
            name="unisolated-commands"
            label={t("settings.control.isolation.label")}
            options={[
              { value: "ask", label: t("settings.control.isolation.ask.label"), note: t("settings.control.isolation.ask.note") },
              { value: "run", label: t("settings.control.isolation.run.label"), note: t("settings.control.isolation.run.note") },
            ]}
            value={prefs.preference(UNISOLATED_COMMANDS_KEY)?.value === "run" ? "run" : "ask"}
            pending={prefs.pending === UNISOLATED_COMMANDS_KEY}
            onChange={(value) => prefs.write(UNISOLATED_COMMANDS_KEY, value)}
          />
        </SettingsRow>
      )}
      <InlineStatus status={prefs.status} forKey={UNISOLATED_COMMANDS_KEY} />
    </section>
  );
}
