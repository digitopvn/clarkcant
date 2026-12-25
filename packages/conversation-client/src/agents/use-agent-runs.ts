/**
 * Following the coding agents' work while a part of the page shows it.
 *
 * Both hooks only read what the node has stored. Leaving the view stops the reading and nothing else: the agents carry on.
 * A read that fails twice in a row drops what was shown, so nothing stale is drawn as if it were happening now.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import type { CodingAgentRunSummary, CodingAgentsResponse, WorkEntry } from "@clarkcant/contracts";

import { GatewayError, type GatewayClient } from "../api.ts";
import { anyAgentWork, isActiveRun, mergeDetail, type RunDetail } from "./agent-model.ts";

export type AgentClient = Pick<
  GatewayClient,
  "codingAgentRuns" | "codingAgentRun" | "work" | "cancelWork" | "codingAgents" | "openCodingAgentCopy"
>;

/** How often the list is read while an agent is at work, and while none is. */
const BUSY_MS = 2_000;
const IDLE_MS = 5_000;
/** How often the run on screen is read while it goes on. */
const RUN_MS = 1_500;
/** Reads after a run ended, while the node may still be writing down what its copy held at the end. */
const READS_AFTER_END = 2;
const LISTED = 20;

export type ReadStatus = "loading" | "ready" | "failed";

export interface AgentWorkRead {
  readonly runs: readonly CodingAgentRunSummary[];
  readonly work: readonly WorkEntry[];
  readonly status: ReadStatus;
  /** Read again at once, as after a stop. */
  readonly refresh: () => void;
}

const NOTHING: { runs: readonly CodingAgentRunSummary[]; work: readonly WorkEntry[] } = { runs: [], work: [] };

/**
 * The runs and the work list. The runs are read only when the list shows an agent at work or waiting, unless `history`
 * asks for the ended ones too.
 */
export function useAgentWork(client: AgentClient, options: { history: boolean; refreshKey?: number }): AgentWorkRead {
  const { history, refreshKey } = options;
  const [read, setRead] = useState<typeof NOTHING>(NOTHING);
  const [status, setStatus] = useState<ReadStatus>("loading");
  const [asked, setAsked] = useState(0);
  const refresh = useCallback(() => setAsked((count) => count + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    let failures = 0;
    const load = async (): Promise<void> => {
      let busy = false;
      try {
        const work = await client.work();
        busy = anyAgentWork(work);
        const runs = busy || history ? (await client.codingAgentRuns({ limit: LISTED, signal: controller.signal })).runs : [];
        if (controller.signal.aborted) return;
        failures = 0;
        busy ||= runs.some((run) => isActiveRun(run.state));
        setRead({ runs, work });
        setStatus("ready");
      } catch {
        if (controller.signal.aborted) return;
        failures += 1;
        if (failures >= 2) setRead(NOTHING);
        setStatus("failed");
      }
      timer = window.setTimeout(() => void load(), busy ? BUSY_MS : IDLE_MS);
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [client, history, refreshKey, asked]);

  return { ...read, status, refresh };
}

export interface RunRead {
  readonly detail: RunDetail | undefined;
  /** `gone`: the node no longer keeps this run. */
  readonly status: ReadStatus | "gone";
}

/** One run, followed until it has ended and everything about it was read. */
export function useRunDetail(client: AgentClient, runId: string | undefined, refreshKey: number): RunRead {
  const [detail, setDetail] = useState<RunDetail | undefined>(undefined);
  const [status, setStatus] = useState<RunRead["status"]>("loading");
  const held = useRef<RunDetail | undefined>(undefined);

  useEffect(() => {
    if (runId === undefined) return undefined;
    if (held.current?.run.runId !== runId) {
      held.current = undefined;
      setDetail(undefined);
      setStatus("loading");
    }
    const controller = new AbortController();
    let timer: number | undefined;
    let afterEnd = 0;
    let failures = 0;
    const load = async (): Promise<void> => {
      let next: number | undefined = RUN_MS;
      try {
        const answer = await client.codingAgentRun(runId, { after: held.current?.cursor ?? 0, signal: controller.signal });
        if (controller.signal.aborted) return;
        failures = 0;
        held.current = mergeDetail(held.current, answer);
        setDetail(held.current);
        setStatus("ready");
        if (answer.more) next = 0;
        else if (!isActiveRun(answer.run.state)) {
          afterEnd += 1;
          if (answer.changes?.final === true || answer.run.mode === "review" || afterEnd > READS_AFTER_END) next = undefined;
        }
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof GatewayError && cause.status === 404) {
          held.current = undefined;
          setDetail(undefined);
          setStatus("gone");
          return;
        }
        failures += 1;
        if (failures >= 2) {
          held.current = undefined;
          setDetail(undefined);
        }
        setStatus("failed");
        next = IDLE_MS;
      }
      if (next !== undefined) timer = window.setTimeout(() => void load(), next);
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [client, runId, refreshKey]);

  return { detail: detail?.run.runId === runId ? detail : undefined, status };
}

export type FoundAgents = CodingAgentsResponse | "loading" | "failed";

/**
 * Which coding agents the node finds installed. Asking runs each one's version and sign-in check, so it is asked once
 * each time the list comes on screen rather than on a timer.
 */
export function useFoundAgents(client: AgentClient, wanted: boolean): FoundAgents {
  const [found, setFound] = useState<FoundAgents>("loading");
  useEffect(() => {
    if (!wanted) return undefined;
    const controller = new AbortController();
    setFound("loading");
    client.codingAgents(controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setFound(next);
      },
      () => {
        if (!controller.signal.aborted) setFound("failed");
      },
    );
    return () => controller.abort();
  }, [client, wanted]);
  return found;
}
