/**
 * The coding agents' work as the stage and the agents view draw it, read from the node's run records (`GET
 * /coding-agents/runs`) and its work list (`GET /work`).
 *
 * A part nothing was reported for is absent. Nothing here fills in progress, counts or state an agent did not report.
 */
import type {
  CodingAgentActivityEntry, CodingAgentRunDetail, CodingAgentRunState, CodingAgentRunSummary, WorkEntry,
} from "@clarkcant/contracts";

/** Which of the known agents this is, for its mark and colour. `other` is one this build has no mark of its own for. */
export type AgentKind = "claude" | "codex" | "agy" | "other";

export function agentKind(runtimeOrName: string): AgentKind {
  if (/claude/iu.test(runtimeOrName)) return "claude";
  if (/codex/iu.test(runtimeOrName)) return "codex";
  return /antigravity|agy/iu.test(runtimeOrName) ? "agy" : "other";
}

/** The colour that tells one agent from another, from the drawn theme. The name beside it says the same. */
export function agentTint(kind: AgentKind): string {
  if (kind === "claude") return "var(--cc-warning)";
  return kind === "codex" ? "color-mix(in oklab, var(--cc-success) 60%, var(--cc-accent))" : "var(--cc-accent)";
}

/** The two letters on an agent's mark. */
export function agentMark(kind: AgentKind, name: string): string {
  if (kind === "claude") return "cl";
  if (kind === "codex") return "cx";
  return kind === "agy" ? "ag" : name.trim().slice(0, 2).toLowerCase();
}

export type AgentState =
  | "starting" | "working" | "reading" | "editing" | "command" | "stopping" | "waiting"
  | "done" | "failed" | "stopped" | "unknown";

export const isActiveRun = (state: CodingAgentRunState): boolean =>
  state === "starting" || state === "running" || state === "stop-requested";

export function runState(run: Pick<CodingAgentRunSummary, "state" | "current">): AgentState {
  switch (run.state) {
    case "starting":
      return "starting";
    case "stop-requested":
      return "stopping";
    case "succeeded":
      return "done";
    case "failed":
      return "failed";
    case "stopped":
      return "stopped";
    case "unknown":
      return "unknown";
    case "running":
      switch (run.current?.tool) {
        case "edit":
        case "write":
          return "editing";
        case "read":
        case "search":
          return "reading";
        case "command":
          return "command";
        default:
          return "working";
      }
  }
}

/** One agent's piece of work that goes on or waits. */
export interface AgentCard {
  /** The task's id, which is also what a stop takes. */
  readonly workId: string;
  readonly run: CodingAgentRunSummary | undefined;
  readonly kind: AgentKind;
  readonly name: string;
  readonly conversationId: string | undefined;
  readonly goal: string | undefined;
  readonly state: AgentState;
  /** The agent this one waits for, by its name. */
  readonly waitsFor: string | undefined;
  /** The last line it wrote while it works: its words, shown as a quote. */
  readonly said: string | undefined;
}

const agentWork = (work: readonly WorkEntry[]): WorkEntry[] =>
  work.filter((entry) => entry.kind === "task" && entry.agent !== undefined && (entry.state === "running" || entry.state === "queued"));

/** Whether the work list holds anything an agent does or waits to do, so the runs are worth reading. */
export const anyAgentWork = (work: readonly WorkEntry[]): boolean => agentWork(work).length > 0;

/** What the stage draws a card for: the runs going on, then what waits. Oldest first, so a card keeps its place. */
export function agentCards(runs: readonly CodingAgentRunSummary[], work: readonly WorkEntry[]): AgentCard[] {
  const listed = new Map(agentWork(work).map((entry) => [entry.workId, entry]));
  const active = runs.filter((run) => isActiveRun(run.state));
  const cards: (AgentCard & { startedAt: string })[] = active.map((run) => {
    const entry = listed.get(run.taskId);
    listed.delete(run.taskId);
    return {
      workId: run.taskId,
      run,
      kind: agentKind(run.agent.runtimeId),
      name: run.agent.name,
      conversationId: run.conversationId,
      goal: run.goal ?? entry?.title,
      state: runState(run),
      waitsFor: undefined,
      said: entry?.lastWords ?? run.lastMessage?.text,
      startedAt: run.startedAt,
    };
  });
  for (const entry of listed.values()) {
    const name = entry.agent!;
    cards.push({
      workId: entry.workId,
      run: undefined,
      kind: agentKind(name),
      name,
      conversationId: entry.conversationId,
      goal: entry.title,
      // Listed as running with no run recorded yet: the node is starting it.
      state: entry.state === "queued" ? "waiting" : "starting",
      waitsFor: entry.waitsFor,
      said: entry.lastWords,
      startedAt: entry.startedAt,
    });
  }
  const rank = (card: AgentCard): number => (card.state === "waiting" ? 2 : card.run?.mode === "review" ? 1 : 0);
  return cards
    .sort((one, other) => rank(one) - rank(other) || one.startedAt.localeCompare(other.startedAt) || one.workId.localeCompare(other.workId))
    .map(({ startedAt: _startedAt, ...card }) => card);
}

/** The first two cards stand on the left of the Orb, the rest on the right. */
export function cardColumns<T>(cards: readonly T[]): readonly [readonly T[], readonly T[]] {
  return [cards.slice(0, 2), cards.slice(2)];
}

/** The project every card with one names, or nothing when they differ or none says. */
export function commonProject(cards: readonly AgentCard[]): string | undefined {
  const projects = new Set(cards.flatMap((card) => card.run?.project ?? []));
  return projects.size === 1 ? [...projects][0] : undefined;
}

/** What starts once this agent is done: waiting work of the same conversation that names it. */
export function waitingOn(work: readonly WorkEntry[], agent: string, conversationId: string): WorkEntry[] {
  return agentWork(work).filter((entry) => entry.state === "queued" && entry.waitsFor === agent && entry.conversationId === conversationId);
}

/** A run as followed: every entry read so far, in the order they first appeared. */
export interface RunDetail {
  readonly run: CodingAgentRunSummary;
  readonly entries: readonly CodingAgentActivityEntry[];
  readonly cursor: number;
  readonly dropped: number;
  readonly plan: CodingAgentRunDetail["plan"];
  readonly changes: CodingAgentRunDetail["changes"];
}

/** The node keeps this many entries for one run; the page keeps no more. */
const KEPT_ENTRIES = 400;

/** One more read of a run added to what was read before. An entry that changed replaces itself. */
export function mergeDetail(before: RunDetail | undefined, next: CodingAgentRunDetail): RunDetail {
  const same = before?.run.runId === next.run.runId ? before : undefined;
  const entries = new Map(same?.entries.map((entry) => [entry.id, entry]));
  for (const event of next.events) entries.set(event.id, event);
  return {
    run: next.run,
    entries: [...entries.values()].sort((one, other) => one.position - other.position).slice(-KEPT_ENTRIES),
    cursor: next.cursor,
    dropped: next.dropped,
    plan: next.plan,
    changes: next.changes,
  };
}

/** How long something took, in whole minutes once it is over a minute. */
export function elapsed(fromIso: string, toIso: string | undefined, locale: string, now: Date = new Date()): string | undefined {
  const ms = (toIso === undefined ? now.getTime() : Date.parse(toIso)) - Date.parse(fromIso);
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  const unit = (value: number, name: "second" | "minute" | "hour"): string =>
    new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
  if (ms < 60_000) return unit(Math.floor(ms / 1000), "second");
  const minutes = Math.floor(ms / 60_000);
  return minutes < 60 ? unit(minutes, "minute") : `${unit(Math.floor(minutes / 60), "hour")} ${unit(minutes % 60, "minute")}`;
}

/** The hour and minute, in the reader's own timezone. */
export function clock(iso: string, locale: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? "" : new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(at);
}
