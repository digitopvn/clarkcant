import { type ReactElement, useCallback, useRef, useState } from "react";

import type { WorkEntry } from "@clarkcant/contracts";

import { AgentWords, StopWork, waitsForWords } from "./agent-work.tsx";
import type { GatewayClient } from "./api.ts";
import { PutOnCanvas } from "./canvas/canvas-entry.tsx";
import { useT } from "./i18n/locale-context.tsx";
import { useNodeEvents } from "./use-node-events.ts";

interface BackgroundState {
  running: number;
  queued: number;
  sessions: { sessionId: string; title: string; status: string }[];
}

/** The conversations whose agents' work ended or began since it was last read. */
function movedIn(before: readonly WorkEntry[], now: readonly WorkEntry[]): string[] {
  const still = new Map(now.map((entry) => [entry.workId, entry]));
  return [...new Set(before.flatMap((entry) => {
    const same = still.get(entry.workId);
    const stands = same !== undefined && (same.waitsFor === undefined) === (entry.waitsFor === undefined);
    return stands || entry.conversationId === undefined ? [] : [entry.conversationId];
  }))];
}

/** The conversation a piece of work was asked in, when it is not the one on screen. */
export function askedElsewhere(entry: Pick<WorkEntry, "conversationId">, conversationId: string | undefined): string | undefined {
  return entry.conversationId === conversationId ? undefined : entry.conversationId;
}

/**
 * The work running behind the conversation, as a mark in the header: Clark's own, and what coding agents are at or
 * wait to do.
 *
 * Absent when there is nothing running: a header that always shows "0 background" is a header with a permanent line of
 * noise, and the count is only interesting when it is not zero. What the last piece of work *did* is not here — that is
 * a message in the conversation, which carries the result and outlives the node's process, while this mark is a glance
 * at work in flight.
 *
 * Read again when the node says work changed (`useNodeEvents`), and on a timer only while it cannot say.
 */
export function BackgroundSessionsMark({
  client,
  refreshKey = 0,
  onWorkMoved,
  conversationId,
  onOpenConversation,
}: {
  client: GatewayClient;
  /** The conversation on screen, so work asked for in another one can be followed back to it. */
  conversationId?: string | undefined;
  /** Opens another conversation. Absent when this page may not leave the one it is in. */
  onOpenConversation?: ((conversationId: string) => void) | undefined;
  /**
   * An agent's work ended, was stopped, or stopped waiting and began. The node has written that in the conversation it
   * was asked in, and this is how an open one hears of it.
   */
  onWorkMoved?: (conversationIds: readonly string[]) => void;
  /**
   * Changes when something has just started work, to make this read again now.
   *
   * The number has to appear when somebody on this page causes it, without waiting for the node to say so.
   */
  refreshKey?: number;
}): ReactElement | null {
  const t = useT();
  const [state, setState] = useState<BackgroundState>({ running: 0, queued: 0, sessions: [] });
  const [agents, setAgents] = useState<readonly WorkEntry[]>([]);
  /** Where each of Clark's own pieces of work was asked, as the work list has it. */
  const [askedIn, setAskedIn] = useState<ReadonlyMap<string, string>>(new Map());
  const [asked, setAsked] = useState(0);
  const again = useCallback(() => setAsked((count) => count + 1), []);
  const seen = useRef<readonly WorkEntry[]>([]);
  const moved = useRef(onWorkMoved);
  moved.current = onWorkMoved;

  useNodeEvents(client, {
    topics: ["work.changed"],
    refreshKey: `${String(refreshKey)}:${String(asked)}`,
    load: (live) =>
      Promise.all([
        client.work().then(
          (work) => {
            if (!live()) return;
            const now = work.filter(({ kind, agent, state: how }) => kind === "task" && agent !== undefined && (how === "running" || how === "queued"));
            const changed = movedIn(seen.current, now);
            seen.current = now;
            setAgents(now);
            setAskedIn(new Map(work.flatMap((entry) => (entry.kind === "background" && entry.conversationId !== undefined ? [[entry.workId, entry.conversationId]] : []))));
            if (changed.length > 0) moved.current?.(changed);
          },
          // What an agent was at a moment ago is not what it is at now, so nothing is said of it until the node answers.
          (cause: unknown) => {
            if (live()) setAgents([]);
            throw cause;
          },
        ),
        // A node that cannot answer is not a reason to draw a mark: the header says what it knows, and nothing here
        // is worth showing a failure for.
        client.backgroundSessions().then((loaded) => { if (live()) setState(loaded); }),
      ]),
  });

  // Nothing running, nothing to say. A finished session is not drawn: its outcome is in the conversation, and a mark
  // that stayed after the work ended would be a permanent line about something that is over.
  // Waiting work counts as something to say: a request that is queued behind the node's limit has been accepted and
  // will run, and a person who sent it should see that it is there rather than wonder whether it was lost.
  const running = state.running + agents.filter((agent) => agent.state === "running").length;
  const queued = state.queued + agents.filter((agent) => agent.state === "queued").length;
  if (running === 0 && queued === 0) return null;
  const open = state.sessions.filter((session) => session.status === "running" || session.status === "queued");

  return (
    <div className="cc-bg-mark" data-background-sessions={String(running)} tabIndex={0}>
      <span className="cc-dot" data-state="ready" aria-hidden="true" />
      <span data-background-count="true">
        {t("shell.background.runningCount").replace("{count}", String(running))}
        {queued === 0 ? null : (
          <span data-background-queued={String(queued)}>
            {" · "}
            {t("shell.background.queuedCount").replace("{count}", String(queued))}
          </span>
        )}
      </span>
      <ul className="cc-bg-list" data-background-list="true">
        {open.map((session) => {
          const elsewhere = askedElsewhere({ conversationId: askedIn.get(session.sessionId) }, conversationId);
          return (
            <li key={session.sessionId} data-background-status={session.status} data-background-work={session.sessionId}>
              <span data-background-title="true">{session.title}</span>
              <span className="cc-freshness">
                {t(session.status === "queued" ? "shell.background.queuedSuffix" : "shell.background.runningSuffix")}
              </span>
              <div className="cc-card-actions">
                <StopWork client={client} workId={session.sessionId} title={session.title} onStopped={again} />
                {onOpenConversation !== undefined && elsewhere !== undefined && (
                  <button type="button" className="cc-action" data-open-conversation={elsewhere} onClick={() => onOpenConversation(elsewhere)}>
                    {t("inbox.openConversation")}
                  </button>
                )}
                <PutOnCanvas result={{ thing: { kind: "background-work", workId: session.sessionId } }} />
              </div>
            </li>
          );
        })}
        {agents.map((entry) => {
          const elsewhere = askedElsewhere(entry, conversationId);
          return (
            <li key={entry.workId} data-background-agent={entry.workId} data-background-status={entry.state}>
              <span data-background-title="true">{entry.title}</span>
              <span className="cc-freshness">
                {" — "}
                {[entry.agent, waitsForWords(entry, t) ?? t(entry.state === "queued" ? "canvas.activity.queued" : "canvas.activity.running")].join(" · ")}
              </span>
              <AgentWords agent={entry.agent} words={entry.lastWords} />
              <div className="cc-card-actions">
                <StopWork client={client} workId={entry.workId} title={entry.title} onStopped={again} />
                {onOpenConversation !== undefined && elsewhere !== undefined && (
                  <button type="button" className="cc-action" data-open-conversation={elsewhere} onClick={() => onOpenConversation(elsewhere)}>
                    {t("inbox.openConversation")}
                  </button>
                )}
                {/* What still waits has nothing on the node to stand on the canvas yet. */}
                {entry.waitsFor === undefined && <PutOnCanvas result={{ thing: { kind: "task", taskId: entry.workId } }} />}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
