import type { ReactElement } from "react";

import { useT } from "../i18n/locale-context.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { agentKind } from "./agent-model.ts";
import { AgentMark } from "./agent-parts.tsx";
import type { FoundAgents } from "./use-agent-runs.ts";

/** The coding agents this machine has, as the node just found them, and how far the next one handed work may go. */
export function FoundAgentsPanel({ found, onManage }: { found: FoundAgents; onManage: () => void }): ReactElement {
  const t = useT();
  const installed = typeof found === "string" ? [] : found.agents.filter((agent) => agent.state !== "not-installed");
  return (
    <section className="cc-agent-found" aria-label={t("agents.found.title")} data-agent-found={typeof found === "string" ? found : "ready"}>
      <header>
        <h3>{t("agents.found.title")}</h3>
        <button type="button" className="cc-agent-link" data-agent-manage="true" onClick={onManage}>
          {t("agents.found.manage")}
        </button>
      </header>
      {typeof found === "string" ? (
        <p className="cc-agent-note" role="status">
          {t(found === "loading" ? "agents.found.loading" : "agents.found.failed")}
        </p>
      ) : (
        <>
          <ul>
            {installed.map(({ descriptor, state }) => (
              <li key={descriptor.runtimeId} data-found-agent={descriptor.runtimeId} data-found-state={state}>
                <AgentMark kind={agentKind(descriptor.runtimeId)} name={descriptor.displayName} />
                <span className="cc-agent-found-name">{descriptor.displayName}</span>
                <span className="cc-agent-found-state">{t(`settings.control.agents.state.${state}`)}</span>
              </li>
            ))}
          </ul>
          <p className="cc-agent-note">{fillMessage(t("agents.found.posture"), { posture: t(`settings.control.agents.posture.${found.posture}.label`) })}</p>
        </>
      )}
    </section>
  );
}
