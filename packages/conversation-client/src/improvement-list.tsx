import { useEffect, useState, type ReactElement } from "react";

import type { CodingAgentsResponse, ImprovementsResponse } from "@clarkcant/contracts";

import type { MessageKey } from "./i18n/messages.ts";

/**
 * The list an `/improvements` card shows, read from the node each time it is drawn so that nothing in the conversation
 * keeps a claim after the records behind it are gone. Reading it changes
 * nothing. Start, handing a finding to one of the coding agents installed here, Dismiss and showing dismissed ones again
 * are the person's own, sent as the commands they could type.
 */

type Read = ImprovementsResponse | "loading" | "failed";

export interface ImprovementActions {
  /** With `agent`, the finding goes to that installed coding agent; without, Clark works on it itself. */
  onStart?: ((hypothesisId: string, agent?: string) => void) | undefined;
  onDismiss?: ((hypothesisId: string) => void) | undefined;
  onRestore?: (() => void) | undefined;
}

/** The display names of the coding agents that can be handed work now, as the node found them. */
const readyAgents = (found: CodingAgentsResponse): string[] =>
  found.agents.flatMap(({ state, descriptor }) => (state === "available" ? [descriptor.displayName] : []));

export function ImprovementList({ t, read, readAgents, ...actions }: {
  t: (key: MessageKey) => string;
  read: () => Promise<ImprovementsResponse>;
  readAgents?: (() => Promise<CodingAgentsResponse>) | undefined;
} & ImprovementActions): ReactElement {
  const [answer, setAnswer] = useState<Read>("loading");
  useEffect(() => {
    let shown = true;
    read().then(
      (value) => shown && setAnswer(value),
      () => shown && setAnswer("failed"),
    );
    return () => {
      shown = false;
    };
  }, [read]);
  // A node that runs no coding agent, or cannot say, offers none.
  const [agents, setAgents] = useState<string[]>([]);
  useEffect(() => {
    let shown = true;
    readAgents?.().then(
      (found) => shown && setAgents(readyAgents(found)),
      () => shown && setAgents([]),
    );
    return () => {
      shown = false;
    };
  }, [readAgents]);
  return <ImprovementListView t={t} answer={answer} agents={agents} {...actions} />;
}

export function ImprovementListView({ t, answer, agents = [], onStart, onDismiss, onRestore }: {
  t: (key: MessageKey) => string;
  answer: Read;
  agents?: readonly string[];
} & ImprovementActions): ReactElement {
  if (answer === "loading") return <p className="cc-list-subtitle">{t("commandCard.improvements.loading")}</p>;
  if (answer === "failed") return <p className="cc-list-subtitle" role="alert">{t("commandCard.improvements.failed")}</p>;
  const restore = answer.dismissed === 0 || onRestore === undefined ? null : (
    <button type="button" className="cc-action" onClick={onRestore}>
      {t("commandCard.improvements.restore")} ({answer.dismissed})
    </button>
  );
  if (answer.hypotheses.length === 0) {
    return (
      <>
        <p className="cc-list-subtitle">{t("commandCard.improvements.none")}</p>
        {restore}
      </>
    );
  }
  return (
    <>
    <ul className="cc-list">
      {answer.hypotheses.map((hypothesis) => (
        <li key={hypothesis.hypothesisId} className="cc-list-item cc-command-row">
          <div className="cc-list-main">
            <div className="cc-list-text">
              <span className="cc-list-title">{hypothesis.finding}</span>
              <span className="cc-list-subtitle">{hypothesis.proposedChange}</span>
              {onStart !== undefined ? null : (
                <span className="cc-list-subtitle">
                  {t("commandCard.improvements.work")} <code>/improvements work {hypothesis.hypothesisId}</code>
                </span>
              )}
            </div>
          </div>
          {onStart === undefined && onDismiss === undefined ? null : (
            <div className="cc-command-actions">
              {onStart === undefined ? null : (
                <button
                  type="button"
                  className="cc-action"
                  aria-label={`${t("commandCard.improvements.start")}: ${hypothesis.finding}`}
                  onClick={() => onStart(hypothesis.hypothesisId)}
                >
                  {t("commandCard.improvements.start")}
                </button>
              )}
              {onStart === undefined ? null : agents.map((agent) => (
                <button
                  key={agent}
                  type="button"
                  className="cc-action"
                  aria-label={`${t("commandCard.improvements.handTo").replace("{agent}", agent)}: ${hypothesis.finding}`}
                  onClick={() => onStart(hypothesis.hypothesisId, agent)}
                >
                  {t("commandCard.improvements.handTo").replace("{agent}", agent)}
                </button>
              ))}
              {onDismiss === undefined ? null : (
                <button
                  type="button"
                  className="cc-action"
                  aria-label={`${t("commandCard.improvements.dismiss")}: ${hypothesis.finding}`}
                  onClick={() => onDismiss(hypothesis.hypothesisId)}
                >
                  {t("commandCard.improvements.dismiss")}
                </button>
              )}
            </div>
          )}
        </li>
      ))}
    </ul>
    {restore}
    </>
  );
}
