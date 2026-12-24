import { useState, type ReactElement } from "react";

import type { WorkEntry } from "@clarkcant/contracts";

import type { GatewayClient } from "./api.ts";
import { fillMessage } from "./i18n/fill-message.ts";
import { useT } from "./i18n/locale-context.tsx";

/**
 * The last line an agent wrote while it works, as a quote with its name on it, so it is never read as something Clark
 * says. Nothing is drawn while it has written nothing. No live region: it changes often, and nobody asked to hear it.
 */
export function AgentWords({ agent, words }: { agent: string | undefined; words: string | undefined }): ReactElement | null {
  const t = useT();
  if (agent === undefined || words === undefined) return null;
  return (
    <p className="cc-agent-words" data-agent-words={agent}>
      <span>{fillMessage(t("work.agentWords"), { agent })}</span> <q dir="auto">{words}</q>
    </p>
  );
}

/** What a waiting agent waits for, in a few words. */
export function waitsForWords(entry: Pick<WorkEntry, "waitsFor">, t: ReturnType<typeof useT>): string | undefined {
  return entry.waitsFor === undefined ? undefined : fillMessage(t("work.waitsFor"), { agent: entry.waitsFor });
}

/** Stops one piece of work that goes on or waits. The list it stands in says when it has ended. */
export function StopWork({ client, workId, title, disabled = false, onStopped }: {
  client: Pick<GatewayClient, "cancelWork">;
  workId: string;
  title: string;
  disabled?: boolean;
  onStopped?: () => void;
}): ReactElement {
  const t = useT();
  const [state, setState] = useState<"stopping" | "failed" | undefined>(undefined);
  const stop = (): void => {
    setState("stopping");
    client.cancelWork(workId).then(() => onStopped?.(), () => setState("failed"));
  };
  return (
    <>
      <button
        type="button"
        className="cc-action"
        data-stop-work={workId}
        aria-label={fillMessage(t("work.stopNamed"), { title })}
        disabled={disabled || state === "stopping"}
        onClick={stop}
      >
        {t(state === "stopping" ? "work.stopping" : "work.stop")}
      </button>
      {state === "failed" && <span className="cc-freshness" role="alert">{t("work.stopFailed")}</span>}
    </>
  );
}
