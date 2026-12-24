import { basename } from "node:path";

import {
  CODING_AGENT_ACTIVITY_LIMITS as LIMITS,
  type CodingAgentActivityEntry, type CodingAgentPlan, type CodingAgentRunChanges, type CodingAgentRunDetail,
  type CodingAgentRunSummary, type CodingAgentRunsResponse, type CodingAgentToolEntry,
} from "@clarkcant/contracts";
import { managedBranchFor } from "@clarkcant/project-work";
import {
  codingAgentEntriesAfter, codingAgentProgress, codingAgentRun, getTask, latestCodingAgentEntry, messageById, recentCodingAgentRuns,
  type CodingAgentEntryRecord, type CodingAgentRunRecord,
} from "@clarkcant/storage";

import type { NodeServices } from "../services.ts";
import { keptCopyPath } from "./kept-copies.ts";
import { codingAgentOf } from "./task-scope.ts";

/**
 * What a surface reads about coding agent runs: the stored activity, with what the run's own records say about it.
 * Only reads. A part nothing was reported for is left out.
 */

type Services = Pick<NodeServices, "runtime" | "conductor">;

const excerpt = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, max - 1)}…`);

function entryOf(row: CodingAgentEntryRecord, ended: boolean): CodingAgentActivityEntry {
  const document = JSON.parse(row.document) as Record<string, unknown>;
  // A call the node never wrote the end of, because it stopped under the run. Nothing runs it now.
  if (ended && document.kind === "tool" && document.status === "running") document.status = "unknown";
  return { ...document, id: row.entryId, position: row.position, seq: row.seq } as CodingAgentActivityEntry;
}

function planSummary(document: string | undefined): CodingAgentRunSummary["plan"] {
  if (document === undefined) return undefined;
  const { steps } = JSON.parse(document) as CodingAgentPlan;
  if (steps.length === 0) return undefined;
  const current = steps.find((step) => step.status === "in-progress")?.text;
  return { done: steps.filter((step) => step.status === "completed").length, total: steps.length, ...(current === undefined ? {} : { current }) };
}

function totals(document: string | undefined): CodingAgentRunSummary["changes"] {
  if (document === undefined) return undefined;
  const { fileCount, added, removed, observedAt, final } = JSON.parse(document) as CodingAgentRunChanges;
  return { fileCount, added, removed, observedAt, final };
}

function summaryOf(services: Services, run: CodingAgentRunRecord): CodingAgentRunSummary {
  const { db } = services.runtime;
  const ended = run.endedAt !== undefined;
  const task = getTask(db, run.taskId);
  const work = task && codingAgentOf(task);
  const message = work && messageById(db, run.conversationId, work.messageId);
  const progress = codingAgentProgress(db, run.runId);
  const said = latestCodingAgentEntry(db, run.runId, "message");
  const running = ended ? undefined : latestCodingAgentEntry(db, run.runId, "running-tool");
  const lastMessage = said && (entryOf(said, ended) as Extract<CodingAgentActivityEntry, { kind: "message" }>);
  const current = running && (entryOf(running, ended) as CodingAgentToolEntry);
  const resource = task?.resources?.[0];
  const project = resource?.kind === "repository" ? excerpt(basename(resource.path), 255) : "";
  // A review works in a copy it may not change, which is nothing to open or bring over.
  const copyPath = work !== undefined && work.review === undefined ? keptCopyPath(services, run.checkoutTaskId) : undefined;
  const goal = task === undefined ? "" : excerpt(task.goal, LIMITS.goal);
  const plan = planSummary(progress.plan);
  const changes = totals(progress.changes);
  return {
    runId: run.runId as CodingAgentRunSummary["runId"],
    taskId: run.taskId as CodingAgentRunSummary["taskId"],
    conversationId: run.conversationId as CodingAgentRunSummary["conversationId"],
    agent: {
      runtimeId: run.runtimeId as CodingAgentRunSummary["agent"]["runtimeId"], name: run.runtimeName,
      ...(run.runtimeVersion === undefined ? {} : { version: run.runtimeVersion }),
    },
    mode: work?.review === undefined ? "write" : "review",
    posture: run.posture,
    state: run.state,
    startedAt: run.startedAt,
    ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
    ...(goal === "" ? {} : { goal }),
    ...(work === undefined || message === undefined ? {} : {
      asked: {
        messageId: message.messageId as NonNullable<CodingAgentRunSummary["asked"]>["messageId"], at: message.createdAt,
        spoken: message.surface === "voice",
      },
    }),
    ...(project === "" ? {} : { project }),
    ...(work === undefined ? {} : { fromBranch: work.pinnedBranch.branch }),
    ...(copyPath === undefined ? {} : {
      copy: {
        copyId: run.checkoutTaskId as CodingAgentRunSummary["taskId"], branch: managedBranchFor(run.checkoutTaskId), path: copyPath,
      },
    }),
    seq: progress.seq,
    ...(lastMessage === undefined ? {} : { lastMessage: { text: excerpt(lastMessage.text, LIMITS.excerpt), at: lastMessage.at } }),
    ...(current === undefined ? {} : {
      current: {
        id: current.id, tool: current.tool, name: current.name, startedAt: current.at,
        ...(current.title === undefined ? {} : { title: current.title }),
        ...(current.target === undefined ? {} : { target: current.target }),
        ...(current.files === undefined ? {} : { files: current.files }),
      },
    }),
    ...(plan === undefined ? {} : { plan }),
    ...(changes === undefined ? {} : { changes }),
  };
}

export function listCodingAgentRuns(services: Services, filter: { conversationId?: string; limit: number }): CodingAgentRunsResponse {
  const { db, identity } = services.runtime;
  return { runs: recentCodingAgentRuns(db, identity.nodeId, filter).map((run) => summaryOf(services, run)) };
}

export function readCodingAgentRun(services: Services, runId: string, page: { after: number; limit: number }): CodingAgentRunDetail | undefined {
  const { db, identity } = services.runtime;
  const run = codingAgentRun(db, runId);
  if (run === undefined || run.nodeId !== identity.nodeId) return undefined;
  const rows = codingAgentEntriesAfter(db, runId, page.after, page.limit + 1);
  const more = rows.length > page.limit;
  const events = rows.slice(0, page.limit).map((row) => entryOf(row, run.endedAt !== undefined));
  const progress = codingAgentProgress(db, runId);
  return {
    run: summaryOf(services, run),
    events,
    cursor: more ? events.at(-1)?.seq ?? page.after : progress.seq,
    more,
    dropped: progress.dropped,
    ...(progress.plan === undefined ? {} : { plan: JSON.parse(progress.plan) as CodingAgentPlan }),
    ...(progress.changes === undefined ? {} : { changes: JSON.parse(progress.changes) as CodingAgentRunChanges }),
  };
}
