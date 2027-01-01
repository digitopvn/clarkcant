import { useEffect, useState, type ReactElement } from "react";

import type { ImprovementsResponse } from "@clarkcant/contracts";

import type { MessageKey } from "./i18n/messages.ts";

/**
 * The list an `/improvements` card shows, read from the node each time it is drawn so that nothing in the conversation
 * keeps a claim after the records behind it are gone. Reading it changes
 * nothing. Start, Dismiss and showing dismissed ones again are the person's own, sent as the commands they could type.
 */

type Read = ImprovementsResponse | "loading" | "failed";

export interface ImprovementActions {
  onStart?: ((hypothesisId: string) => void) | undefined;
  onDismiss?: ((hypothesisId: string) => void) | undefined;
  onRestore?: (() => void) | undefined;
}

export function ImprovementList({ t, read, ...actions }: {
  t: (key: MessageKey) => string;
  read: () => Promise<ImprovementsResponse>;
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
  return <ImprovementListView t={t} answer={answer} {...actions} />;
}

export function ImprovementListView({ t, answer, onStart, onDismiss, onRestore }: {
  t: (key: MessageKey) => string;
  answer: Read;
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
