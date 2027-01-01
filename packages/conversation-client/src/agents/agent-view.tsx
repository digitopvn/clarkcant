/**
 * One coding agent's run, seen whole: what it was asked, the steps it reports, the files its copy holds otherwise, and
 * what it did as it went.
 *
 * Everything is read from the node's records (`GET /coding-agents/runs…`). A part nothing was reported for is left out.
 * Closing the view only stops the reading: the agent carries on, and focus goes back to where the view was opened from.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type KeyboardEvent as ReactKeyboardEvent } from "react";

import type { CodingAgentActivityEntry, CodingAgentRunSummary, CodingAgentToolEntry, WorkEntry } from "@clarkcant/contracts";

import { StopWork } from "../agent-work.tsx";
import { fillMessage } from "../i18n/fill-message.ts";
import { useLocale, useT } from "../i18n/locale-context.tsx";
import { returnFocusTarget } from "../Modal.tsx";
import { keepTabIn } from "../tab-loop.ts";
import { agentCards, agentKind, clock, elapsed, isActiveRun, runState, waitingOn, type RunDetail } from "./agent-model.ts";
import { AgentMark, AgentStatePill, LineCounts, useFileCountLabel, useStateLabel } from "./agent-parts.tsx";
import { FoundAgentsPanel } from "./found-agents.tsx";
import { useAgentWork, useFoundAgents, useRunDetail, type AgentClient } from "./use-agent-runs.ts";

export interface AgentViewProps {
  client: AgentClient;
  /** The conversation on screen: only its own agents can be sent a message. */
  conversationId: string | undefined;
  /** The run to show first; otherwise the first one going on, or the latest. */
  runId: string | undefined;
  onClose: () => void;
  /** Open where the agents are set up. */
  onManage: () => void;
  /** Put a sentence in the composer for the person to finish and send. */
  onMessage: (sentence: string) => void;
}

const TABS = ["activity", "changes", "output"] as const;
type Tab = (typeof TABS)[number];
/** How many runs the switcher holds: every one going on, then the latest that ended. */
const SWITCHED = 6;

export function AgentView({ client, conversationId, runId, onClose, onManage, onMessage }: AgentViewProps): ReactElement {
  const t = useT();
  const dialog = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const { runs, work, status, refresh } = useAgentWork(client, { history: true });
  const [picked, setPicked] = useState(runId);
  useEffect(() => setPicked(runId), [runId]);
  const [stopped, setStopped] = useState(0);

  const running = runs.filter((run) => isActiveRun(run.state));
  const switched = [...running, ...runs.filter((run) => !isActiveRun(run.state))].slice(0, Math.max(SWITCHED, running.length));
  const selected = picked ?? switched[0]?.runId;
  // Held once chosen by default, so a run that starts later does not take the screen from the one being read.
  useEffect(() => {
    if (picked === undefined && selected !== undefined) setPicked(selected);
  }, [picked, selected]);
  const { detail, status: detailStatus } = useRunDetail(client, selected, stopped);
  const waiting = agentCards(runs, work).filter((card) => card.run === undefined);
  const nothing = status === "ready" && selected === undefined;
  const found = useFoundAgents(client, nothing);
  const stateLabel = useStateLabel();

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement;
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      const node = dialog.current;
      const dialogs = document.querySelectorAll('[data-modal="true"]');
      if (node === null || dialogs.item(dialogs.length - 1) !== node) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        close.current();
        return;
      }
      if (event.key !== "Tab") return;
      event.stopImmediatePropagation();
      keepTabIn(event, node);
    };
    document.addEventListener("keydown", onKey);
    const node = dialog.current;
    return () => {
      document.removeEventListener("keydown", onKey);
      // Focus goes back where the view was opened from, unless something else (Settings, say) has taken it since.
      const held = document.activeElement;
      if (held === null || held === document.body || node?.contains(held) === true) returnFocusTarget(opener)?.focus();
    };
  }, []);

  const afterStop = useCallback((): void => {
    refresh();
    setStopped((count) => count + 1);
    // The Stop button goes once the run ends; the keyboard stays in the view rather than falling to the page.
    closeButton.current?.focus();
  }, [refresh]);

  return (
    <div
      className="cc-agent-view"
      role="dialog"
      aria-modal="true"
      aria-label={t("agents.title")}
      ref={dialog}
      tabIndex={-1}
      data-modal="true"
      data-agent-view={selected ?? "none"}
    >
      <div className="cc-agent-view-top">
        <button type="button" className="cc-agent-back" data-agent-view-close="true" ref={closeButton} onClick={onClose}>
          <span aria-hidden="true">‹</span> {t("agents.close")}
        </button>
        <p className="cc-agent-note">{t("agents.closeHint")}</p>
        {(switched.length > 0 || waiting.length > 0) && (
          <nav className="cc-agent-switch" aria-label={t("agents.switch")}>
            <ul>
              {switched.map((run) => (
                <li key={run.runId}>
                  <button
                    type="button"
                    className="cc-agent-switch-item"
                    data-agent-switch={run.runId}
                    aria-pressed={run.runId === selected}
                    onClick={() => setPicked(run.runId)}
                  >
                    <AgentMark kind={agentKind(run.agent.runtimeId)} name={run.agent.name} small />
                    <span className="cc-agent-switch-name">{run.agent.name}</span>
                    <span className="cc-agent-switch-state">{stateLabel(runState(run))}</span>
                  </button>
                </li>
              ))}
              {waiting.map((card) => (
                <li key={card.workId} className="cc-agent-switch-item" data-agent-switch-waiting={card.workId}>
                  <AgentMark kind={card.kind} name={card.name} small />
                  <span className="cc-agent-switch-name">{card.name}</span>
                  <span className="cc-agent-switch-state">{stateLabel(card.state, card.waitsFor)}</span>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>

      {detail !== undefined ? (
        <RunView
          key={detail.run.runId}
          client={client}
          detail={detail}
          next={waitingOn(work, detail.run.agent.name, detail.run.conversationId)}
          steerable={detail.run.conversationId === conversationId}
          onStopped={afterStop}
          onMessage={(sentence) => {
            onClose();
            onMessage(sentence);
          }}
        />
      ) : (
        <div className="cc-agent-empty">
          {nothing ? (
            <>
              <p>{t("agents.empty")}</p>
              <FoundAgentsPanel found={found} onManage={onManage} />
            </>
          ) : (
            <p role="status">
              {t(detailStatus === "gone" ? "agents.gone" : detailStatus === "failed" || status === "failed" ? "agents.failed" : "agents.loading")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function RunView({
  client,
  detail,
  next,
  steerable,
  onStopped,
  onMessage,
}: {
  client: AgentClient;
  detail: RunDetail;
  next: readonly WorkEntry[];
  steerable: boolean;
  onStopped: () => void;
  onMessage: (sentence: string) => void;
}): ReactElement {
  const t = useT();
  const locale = useLocale();
  const { run } = detail;
  const state = runState(run);
  const active = isActiveRun(run.state);
  const name = run.agent.name;
  const kind = agentKind(run.agent.runtimeId);
  const ran = elapsed(run.startedAt, run.endedAt, locale);
  const [folderFailed, setFolderFailed] = useState(false);
  const [tab, setTab] = useState<Tab>("activity");

  return (
    <section className="cc-agent-run" aria-label={name} data-agent-run={run.runId} data-agent-run-state={run.state}>
      <header className="cc-agent-run-head">
        <AgentMark kind={kind} name={name} />
        <div className="cc-agent-run-title">
          <div>
            <h2>{name}</h2>
            <AgentStatePill state={state} />
          </div>
          <ul className="cc-agent-facts">
            {run.mode === "review" && <li>{t("agents.review")}</li>}
            {run.project !== undefined && run.fromBranch !== undefined && (
              <li>{fillMessage(t("agents.fromBranch"), { project: run.project, branch: run.fromBranch })}</li>
            )}
            {run.copy !== undefined && (
              <>
                <li className="cc-agent-mono" title={run.copy.branch}>
                  {run.copy.branch}
                </li>
                <li className="cc-agent-mono" title={run.copy.path}>
                  {run.copy.path}
                </li>
              </>
            )}
            {ran !== undefined && (
              <li>{fillMessage(t(active ? "agents.started" : "agents.ran"), { time: clock(run.startedAt, locale), elapsed: ran })}</li>
            )}
            <li className="cc-agent-chip" data-agent-posture={run.posture}>
              {fillMessage(t("agents.posture"), { posture: t(`settings.control.agents.posture.${run.posture}.label`) })}
            </li>
          </ul>
        </div>
        <div className="cc-agent-actions">
          {run.copy !== undefined && (
            <button
              type="button"
              className="cc-action"
              data-agent-open-folder="true"
              onClick={() => {
                setFolderFailed(false);
                client.openCodingAgentCopy(run.copy!.copyId).catch(() => setFolderFailed(true));
              }}
            >
              {t("agents.openFolder")}
            </button>
          )}
          {steerable && run.state === "running" && (
            <button
              type="button"
              className="cc-action"
              data-agent-message="true"
              aria-label={fillMessage(t("agents.message.named"), { agent: name })}
              onClick={() => onMessage(fillMessage(t("agents.message.draft"), { agent: name }))}
            >
              {t("agents.message")}
            </button>
          )}
          {active && (
            <StopWork
              client={client}
              workId={run.taskId}
              title={run.goal === undefined ? name : `${name}: ${run.goal}`}
              disabled={run.state === "stop-requested"}
              onStopped={onStopped}
            />
          )}
          {folderFailed && (
            <p className="cc-agent-note" role="alert">
              {t("agents.openFolder.failed")}
            </p>
          )}
        </div>
      </header>

      <div className="cc-agent-run-body">
        <Assignment detail={detail} next={next} />
        <div className="cc-agent-stream">
          <RunTabs tab={tab} onTab={setTab} fileCount={detail.changes?.fileCount} live={active} />
          <TabPanel tab={tab} detail={detail} />
        </div>
      </div>
    </section>
  );
}

function Assignment({ detail, next }: { detail: RunDetail; next: readonly WorkEntry[] }): ReactElement {
  const t = useT();
  const locale = useLocale();
  const fileCount = useFileCountLabel();
  const { run, plan, changes } = detail;
  const done = plan?.steps.filter((step) => step.status === "completed").length ?? 0;
  return (
    <div className="cc-agent-assignment">
      {(run.goal !== undefined || run.asked !== undefined) && (
        <section>
          <h3>{t("agents.assigned")}</h3>
          {run.goal !== undefined && (
            <p className="cc-agent-goal" dir="auto" data-agent-goal="true">
              {run.goal}
            </p>
          )}
          {run.asked !== undefined && (
            <p className="cc-agent-note">
              {fillMessage(t(run.asked.spoken ? "agents.asked.spoken" : "agents.asked.typed"), { time: clock(run.asked.at, locale) })}
            </p>
          )}
        </section>
      )}
      {plan !== undefined && plan.steps.length > 0 && (
        <section data-agent-steps={plan.steps.length}>
          <h3>
            {t("agents.steps")} <span className="cc-agent-note">{fillMessage(t("agents.steps.count"), { done, total: plan.steps.length })}</span>
          </h3>
          <ol className="cc-agent-steps">
            {plan.steps.map((step, index) => {
              const at = step.status === "completed" ? step.completedAt : step.startedAt;
              return (
                <li key={`${String(index)}:${step.text}`} data-step-status={step.status}>
                  <span className="cc-agent-time">{at === undefined || step.status === "pending" ? "" : clock(at, locale)}</span>
                  <span className="cc-agent-step-mark" aria-hidden="true">
                    {step.status === "completed" ? "✓" : ""}
                  </span>
                  <span dir="auto">{step.text}</span>
                  <span className="cc-sr-only">
                    {t(step.status === "completed" ? "agents.steps.done" : step.status === "in-progress" ? "agents.steps.now" : "agents.steps.next")}
                  </span>
                </li>
              );
            })}
          </ol>
        </section>
      )}
      {changes !== undefined && (
        <section data-agent-changed={changes.fileCount}>
          <h3>{t("agents.changed")}</h3>
          <p className="cc-agent-note">
            {fileCount(changes.fileCount)} {changes.fileCount > 0 && <LineCounts added={changes.added} removed={changes.removed} />}
          </p>
          <ul className="cc-agent-files">
            {changes.files.slice(0, 6).map((file) => (
              <li key={file.path}>
                <span className="cc-agent-mono" title={file.path}>
                  {file.path}
                </span>
                <LineCounts added={file.added} removed={file.removed} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {next.length > 0 && (
        <section className="cc-agent-next" data-agent-next={next.length}>
          <h3>{t("agents.next")}</h3>
          {next.map((entry) => (
            <p key={entry.workId}>{fillMessage(t("agents.next.waiting"), { agent: entry.agent!, current: run.agent.name, goal: entry.title })}</p>
          ))}
        </section>
      )}
    </div>
  );
}

function RunTabs({
  tab,
  onTab,
  fileCount,
  live,
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  fileCount: number | undefined;
  live: boolean;
}): ReactElement {
  const t = useT();
  const buttons = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});
  const onKeyDown = (event: ReactKeyboardEvent): void => {
    const at = TABS.indexOf(tab);
    const to =
      event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? TABS.length - 1 : undefined;
    if (to === undefined) return;
    event.preventDefault();
    const next = TABS[(to + TABS.length) % TABS.length]!;
    onTab(next);
    buttons.current[next]?.focus();
  };
  return (
    <div className="cc-agent-tabbar">
      <div role="tablist" aria-label={t("agents.tabs")} onKeyDown={onKeyDown}>
        {TABS.map((entry) => (
          <button
            key={entry}
            ref={(node) => {
              buttons.current[entry] = node;
            }}
            type="button"
            role="tab"
            id={`cc-agent-tab-${entry}`}
            aria-selected={entry === tab}
            aria-controls="cc-agent-tabpanel"
            tabIndex={entry === tab ? 0 : -1}
            data-agent-tab={entry}
            onClick={() => onTab(entry)}
          >
            {t(`agents.tab.${entry}`)}
            {entry === "changes" && fileCount !== undefined && fileCount > 0 && <span className="cc-agent-tab-count">{fileCount}</span>}
          </button>
        ))}
      </div>
      {live && (
        <span className="cc-agent-live">
          <span className="cc-agent-pill-dot" aria-hidden="true" />
          {t("agents.live")}
        </span>
      )}
    </div>
  );
}

/** How close to the end counts as reading the newest entry, which keeps it in view as more arrive. */
const AT_END_PX = 40;

function TabPanel({ tab, detail }: { tab: Tab; detail: RunDetail }): ReactElement {
  const panel = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  useLayoutEffect(() => {
    atEnd.current = true;
  }, [tab]);
  useLayoutEffect(() => {
    const node = panel.current;
    if (node !== null && atEnd.current && tab !== "changes") node.scrollTop = node.scrollHeight;
  }, [detail, tab]);
  return (
    <div
      ref={panel}
      className="cc-agent-panel"
      role="tabpanel"
      id="cc-agent-tabpanel"
      aria-labelledby={`cc-agent-tab-${tab}`}
      tabIndex={0}
      data-agent-panel={tab}
      onScroll={(event) => {
        const node = event.currentTarget;
        atEnd.current = node.scrollHeight - node.scrollTop - node.clientHeight <= AT_END_PX;
      }}
    >
      {tab === "activity" ? <Activity detail={detail} /> : tab === "changes" ? <Changes detail={detail} /> : <Output entries={detail.entries} />}
    </div>
  );
}

function Activity({ detail }: { detail: RunDetail }): ReactElement {
  const t = useT();
  if (detail.entries.length === 0) return <p className="cc-agent-note">{t("agents.activity.empty")}</p>;
  return (
    <>
      {detail.dropped > 0 && <p className="cc-agent-note">{fillMessage(t("agents.activity.dropped"), { count: detail.dropped })}</p>}
      <ol className="cc-agent-activity">
        {detail.entries.map((entry) => (
          <ActivityEntry key={entry.id} entry={entry} run={detail.run} />
        ))}
      </ol>
    </>
  );
}

/** What a call was about: its command, pattern or address, or the files it names. */
const subject = (call: CodingAgentToolEntry): string | undefined =>
  call.tool === "command" || call.tool === "search" || call.tool === "web"
    ? (call.target ?? call.title)
    : (call.files?.join(", ") ?? call.target ?? call.title);

function ActivityEntry({ entry, run }: { entry: CodingAgentActivityEntry; run: CodingAgentRunSummary }): ReactElement {
  const t = useT();
  const locale = useLocale();
  const at = <span className="cc-agent-time">{clock(entry.at, locale)}</span>;
  if (entry.kind === "message") {
    return (
      <li data-entry="message">
        <AgentMark kind={agentKind(run.agent.runtimeId)} name={run.agent.name} small />
        <div className="cc-agent-said">
          <span className="cc-sr-only">{fillMessage(t("agents.said"), { agent: run.agent.name })}</span>
          <q dir="auto">{entry.text}</q>
          {entry.question === true && <p className="cc-agent-note">{t("agents.activity.question")}</p>}
        </div>
        {at}
      </li>
    );
  }
  const about = subject(entry);
  const named = entry.tool === "mcp" || entry.tool === "subagent" || entry.tool === "other";
  return (
    <li data-entry="tool" data-tool={entry.tool} data-status={entry.status}>
      <span className="cc-agent-tool-mark" aria-hidden="true">
        {entry.status === "failed" || entry.status === "declined" ? "✕" : entry.status === "running" ? "•" : "›"}
      </span>
      <div className="cc-agent-call">
        <p>
          {t(`agents.tool.${entry.tool}`)} {named && <span className="cc-agent-mono">{entry.name} </span>}
          {about !== undefined && <code dir="auto">{about}</code>}
          {entry.status !== "ok" && <span className="cc-agent-call-status">{t(`agents.tool.${entry.status}`)}</span>}
        </p>
        {entry.output !== undefined && (
          <details>
            <summary>{t("agents.output.show")}</summary>
            <pre>{entry.output}</pre>
          </details>
        )}
      </div>
      {at}
    </li>
  );
}

function Changes({ detail }: { detail: RunDetail }): ReactElement {
  const t = useT();
  const locale = useLocale();
  const fileCount = useFileCountLabel();
  const { changes, run } = detail;
  if (changes === undefined) return <p className="cc-agent-note">{t(run.mode === "review" ? "agents.review" : "agents.files.none")}</p>;
  return (
    <>
      <p className="cc-agent-note">
        {fileCount(changes.fileCount)} {changes.fileCount > 0 && <LineCounts added={changes.added} removed={changes.removed} />}
        {" · "}
        {changes.final ? t("agents.observed.final") : fillMessage(t("agents.observed.live"), { time: clock(changes.observedAt, locale) })}
      </p>
      <ul className="cc-agent-files" data-agent-change-list={changes.files.length}>
        {changes.files.map((file) => (
          <li key={file.path} data-change={file.change}>
            <span className="cc-agent-change">{t(`agents.change.${file.change}`)}</span>
            <span className="cc-agent-mono" title={file.path}>
              {file.path}
            </span>
            {file.binary === true ? <span className="cc-agent-note">{t("agents.change.binary")}</span> : <LineCounts added={file.added} removed={file.removed} />}
          </li>
        ))}
      </ul>
      {changes.truncated && <p className="cc-agent-note">{t("agents.change.truncated")}</p>}
    </>
  );
}

function Output({ entries }: { entries: readonly CodingAgentActivityEntry[] }): ReactElement {
  const t = useT();
  const printed = entries.filter((entry): entry is CodingAgentToolEntry => entry.kind === "tool" && entry.output !== undefined);
  if (printed.length === 0) return <p className="cc-agent-note">{t("agents.output.empty")}</p>;
  return (
    <ol className="cc-agent-output">
      {printed.map((entry) => (
        <li key={entry.id} data-status={entry.status}>
          <p className="cc-agent-mono">
            <span aria-hidden="true">{entry.tool === "command" ? "$ " : "> "}</span>
            {subject(entry) ?? entry.name}
          </p>
          {entry.outputTruncated === true && <p className="cc-agent-note">{t("agents.output.truncated")}</p>}
          <pre>{entry.output}</pre>
          {entry.exitCode !== undefined && <p className="cc-agent-note">{fillMessage(t("agents.tool.exit"), { code: entry.exitCode })}</p>}
        </li>
      ))}
    </ol>
  );
}
