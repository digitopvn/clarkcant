/**
 * The coding agents at work, on the stage: one card each beside the Orb, what was found on this machine, and a line in
 * the middle saying how many there are and what waits for what.
 *
 * Every card is read from the node's records, so a card goes when its work ends; how it ended is in the conversation.
 * Stop on a card stops that one piece of work. The command bar's Stop, which is about this conversation, is another
 * control.
 */
import { useLayoutEffect, useRef, type ReactElement, type RefObject } from "react";
import { createPortal } from "react-dom";

import { AgentWords, StopWork } from "../agent-work.tsx";
import { requestDraft } from "../dashboard/draft-request.ts";
import { fillMessage } from "../i18n/fill-message.ts";
import { useT } from "../i18n/locale-context.tsx";
import { agentCards, cardColumns, commonProject, type AgentCard } from "./agent-model.ts";
import { AgentMark, AgentStatePill, LineCounts, useFileCountLabel, useStateLabel } from "./agent-parts.tsx";
import { FoundAgentsPanel } from "./found-agents.tsx";
import { useAgentWork, useFoundAgents, type AgentClient } from "./use-agent-runs.ts";

export interface StageAgentsProps {
  client: AgentClient;
  /** Changes when this window has just started work, so it is read at once. */
  refreshKey: number;
  /** The conversation on screen: only its own agents can be sent a message. */
  conversationId: string | undefined;
  /** The columns beside the Orb, and the place under it. */
  slots: { start: HTMLElement | null; end: HTMLElement | null; center: HTMLElement | null };
  /** Whether there is room for cards beside the Orb. Without it, one control opens the view of them. */
  lift: boolean;
  onOpen: (runId?: string) => void;
  onManage: () => void;
  composerInput: RefObject<HTMLTextAreaElement | null>;
}

/** Cards of agents stand after the turn's own cards, so a question that waits for an answer stays first. */
const CARD_ORDER = 1000;

export function StageAgents({ client, refreshKey, conversationId, slots, lift, onOpen, onManage, composerInput }: StageAgentsProps): ReactElement | null {
  const { runs, work, refresh } = useAgentWork(client, { history: false, refreshKey });
  const cards = agentCards(runs, work);
  const found = useFoundAgents(client, lift && cards.length > 0);
  const [start, end] = cardColumns(cards);

  // A card goes when its work ends. A keyboard that was on it moves to the composer rather than falling to the page.
  const held = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    if (held.current === undefined || cards.some((card) => card.workId === held.current)) return;
    held.current = undefined;
    const active = document.activeElement;
    if (active === null || active === document.body) composerInput.current?.focus({ preventScroll: true });
  });

  if (cards.length === 0) return null;

  const card = (entry: AgentCard, order: number): ReactElement => (
    <StageAgentCard
      key={entry.workId}
      card={entry}
      order={order}
      client={client}
      steerable={entry.conversationId === conversationId}
      onOpen={onOpen}
      onStopped={refresh}
      onFocus={(focused) => {
        held.current = focused ? entry.workId : undefined;
      }}
    />
  );

  return (
    <>
      {slots.center !== null && createPortal(<Coordination cards={cards} compact={!lift} onOpen={onOpen} />, slots.center)}
      {lift && slots.start !== null && createPortal(start.map((entry, index) => card(entry, CARD_ORDER + index * 2)), slots.start, "agents-start")}
      {lift &&
        slots.end !== null &&
        createPortal(
          <>
            {end.map((entry, index) => card(entry, CARD_ORDER + index * 2 + 1))}
            <div className="cc-agent-found-slot" style={{ order: CARD_ORDER * 2 }}>
              <FoundAgentsPanel found={found} onManage={onManage} />
            </div>
          </>,
          slots.end,
          "agents-end",
        )}
    </>
  );
}

/** How many agents are at work and, when some wait, which work comes first. */
function Coordination({ cards, compact, onOpen }: { cards: readonly AgentCard[]; compact: boolean; onOpen: () => void }): ReactElement {
  const t = useT();
  const stateLabel = useStateLabel();
  const working = cards.filter((card) => card.state !== "waiting");
  const waiting = cards.filter((card) => card.state === "waiting");
  // The chain holds only what really follows from something at work: an agent nothing waits for stays out of it.
  const follows = (next: AgentCard, first: AgentCard): boolean => next.waitsFor === first.name && next.conversationId === first.conversationId;
  const before = working.filter((first) => waiting.some((next) => follows(next, first)));
  const after = waiting.filter((next) => before.some((first) => follows(next, first)));
  const count = working.length === 1 ? t("agents.headline.one") : fillMessage(t("agents.headline.many"), { count: working.length });
  const project = commonProject(cards);
  const chip = (card: AgentCard): ReactElement => (
    <li key={card.workId} data-agent-chain={card.state === "waiting" ? "waiting" : "working"}>
      <AgentMark kind={card.kind} name={card.name} small />
      <span>{card.name}</span>
      {card.state === "waiting" && <span className="cc-sr-only">{stateLabel(card.state, card.waitsFor)}</span>}
    </li>
  );
  return (
    <section className="cc-agent-coordination" aria-label={t("agents.title")} data-agent-coordination={cards.length}>
      <p className="cc-agent-eyebrow">{t("agents.headline.eyebrow")}</p>
      <p className="cc-agent-headline" role="status">
        {project === undefined ? count : fillMessage(t("agents.headline.project"), { headline: count, project })}
      </p>
      {after.length > 0 && (
        <ul className="cc-agent-chain" aria-label={t("agents.chain")}>
          {before.map(chip)}
          <li className="cc-agent-chain-then">
            <span aria-hidden="true">→</span>
            <span className="cc-sr-only">{t("agents.chain.then")}</span>
          </li>
          {after.map(chip)}
        </ul>
      )}
      {compact && (
        <button type="button" className="cc-action" data-agents-open="true" onClick={() => onOpen()}>
          {t("agents.open.compact")}
        </button>
      )}
    </section>
  );
}

function StageAgentCard({
  card,
  order,
  client,
  steerable,
  onOpen,
  onStopped,
  onFocus,
}: {
  card: AgentCard;
  order: number;
  client: AgentClient;
  steerable: boolean;
  onOpen: (runId: string) => void;
  onStopped: () => void;
  onFocus: (focused: boolean) => void;
}): ReactElement {
  const t = useT();
  const fileCount = useFileCountLabel();
  const { run, name, goal } = card;
  const where =
    run?.mode === "review"
      ? t("agents.review")
      : run?.project !== undefined && run.fromBranch !== undefined
        ? fillMessage(t("agents.fromBranch"), { project: run.project, branch: run.fromBranch })
        : run?.project;
  const current = run?.current;
  const plan = run?.plan;
  const changes = run?.changes;
  const hasWork = plan !== undefined || changes !== undefined || current !== undefined;
  const title = goal === undefined ? name : `${name}: ${goal}`;
  return (
    <article
      className="cc-onstage-result cc-agent-card"
      data-stage-agent={card.workId}
      data-agent-kind={card.kind}
      data-agent-state={card.state}
      aria-label={title}
      tabIndex={-1}
      style={{ order }}
      onFocus={() => onFocus(true)}
      onBlur={(event) => {
        if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget)) onFocus(false);
      }}
    >
      <header>
        <AgentMark kind={card.kind} name={name} />
        <div className="cc-agent-card-name">
          <h3>{name}</h3>
          {where !== undefined && <p title={where}>{where}</p>}
        </div>
        <AgentStatePill state={card.state} waitsFor={card.waitsFor} />
      </header>
      {goal !== undefined && (
        <p className="cc-agent-card-goal" dir="auto">
          {goal}
        </p>
      )}
      {hasWork && (
        <ul className="cc-agent-card-work">
          {plan !== undefined && (
            <li data-row="plan" data-step-status={plan.done === plan.total ? "completed" : "pending"}>
              <span className="cc-agent-step-mark" aria-hidden="true">
                {plan.done === plan.total ? "✓" : ""}
              </span>
              <span>{fillMessage(t("agents.steps.count"), { done: plan.done, total: plan.total })}</span>
            </li>
          )}
          {changes !== undefined && (
            <li data-row="changes" data-step-status={changes.fileCount > 0 ? "completed" : "pending"}>
              <span className="cc-agent-step-mark" aria-hidden="true">
                {changes.fileCount > 0 ? "✓" : ""}
              </span>
              <span>{fileCount(changes.fileCount)}</span>
              {changes.fileCount > 0 && <LineCounts added={changes.added} removed={changes.removed} />}
            </li>
          )}
          {plan?.current !== undefined && (
            <li data-row="step" data-step-status="in-progress">
              <span className="cc-agent-step-mark" aria-hidden="true" />
              <span dir="auto">{plan.current}</span>
              <span className="cc-sr-only">{t("agents.steps.now")}</span>
            </li>
          )}
          {current !== undefined && (
            <li data-row="current" data-step-status="in-progress">
              <span className="cc-agent-step-mark" aria-hidden="true" />
              <span className="cc-agent-mono" dir="auto" title={current.target ?? current.title}>
                {t(`agents.tool.${current.tool}`)} {current.tool === "command" ? (current.target ?? current.title ?? current.name) : (current.files?.join(", ") ?? current.target ?? current.title ?? current.name)}
              </span>
            </li>
          )}
        </ul>
      )}
      {current === undefined && <AgentWords agent={name} words={card.said} />}
      <div className="cc-agent-card-actions">
        {steerable && run?.state === "running" && (
          <button
            type="button"
            className="cc-action"
            data-agent-message="true"
            aria-label={fillMessage(t("agents.message.named"), { agent: name })}
            onClick={() => requestDraft(fillMessage(t("agents.message.draft"), { agent: name }))}
          >
            {t("agents.message")}
          </button>
        )}
        {run !== undefined && (
          <button
            type="button"
            className="cc-action"
            data-agent-details="true"
            aria-label={fillMessage(t("agents.details.named"), { agent: name, goal: goal ?? "" })}
            onClick={() => onOpen(run.runId)}
          >
            {t("agents.details")}
          </button>
        )}
        <StopWork client={client} workId={card.workId} title={title} disabled={card.state === "stopping"} onStopped={onStopped} />
      </div>
    </article>
  );
}
