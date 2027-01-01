import type { ReactElement } from "react";

import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import { agentMark, type AgentKind, type AgentState } from "./agent-model.ts";

/** An agent's two letters in its colour. Decoration: its name stands beside it. */
export function AgentMark({ kind, name, small = false }: { kind: AgentKind; name: string; small?: boolean }): ReactElement {
  return (
    <span className="cc-agent-mark" data-agent-kind={kind} {...(small ? { "data-small": "true" } : {})} aria-hidden="true">
      {agentMark(kind, name)}
    </span>
  );
}

export function useStateLabel(): (state: AgentState, waitsFor?: string) => string {
  const t = useT();
  return (state, waitsFor) =>
    state === "waiting" && waitsFor !== undefined ? fillMessage(t("agents.state.waitingFor"), { agent: waitsFor }) : t(`agents.state.${state}`);
}

/** What the agent is doing, in words; the dot only repeats it in colour. */
export function AgentStatePill({ state, waitsFor }: { state: AgentState; waitsFor?: string | undefined }): ReactElement {
  const label = useStateLabel();
  return (
    <span className="cc-agent-pill" data-agent-state={state}>
      <span className="cc-agent-pill-dot" aria-hidden="true" />
      {label(state, waitsFor)}
    </span>
  );
}

/** Added and removed line counts, with words for a screen reader. */
export function LineCounts({ added, removed }: { added: number | undefined; removed: number | undefined }): ReactElement | null {
  const t = useT();
  if (added === undefined && removed === undefined) return null;
  return (
    <span className="cc-agent-counts">
      {added !== undefined && (
        <>
          <span className="cc-agent-added" aria-hidden="true">
            +{added}
          </span>
          <span className="cc-sr-only">{fillMessage(t("agents.files.added"), { count: added })}</span>
        </>
      )}{" "}
      {removed !== undefined && (
        <>
          <span className="cc-agent-removed" aria-hidden="true">
            −{removed}
          </span>
          <span className="cc-sr-only">{fillMessage(t("agents.files.removed"), { count: removed })}</span>
        </>
      )}
    </span>
  );
}

export function useFileCountLabel(): (count: number) => string {
  const t = useT();
  return (count) => {
    if (count === 0) return t("agents.files.none");
    return count === 1 ? t("agents.files.one") : fillMessage(t("agents.files.many"), { count });
  };
}
