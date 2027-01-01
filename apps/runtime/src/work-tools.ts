import type { ToolDefinition } from "@clarkcant/pi-adapter";

import { nodeWork, type WorkSupervisor, type WorkView } from "./work-supervisor.ts";
import { refused } from "./tool-outcome.ts";

/**
 * "What is running" and "stop that", as tools the main agent can call.
 *
 * The person talks to one Clark and never sees a process list, so these questions reach the node through the
 * conversation: "what are you still doing?", "stop the one about the report". The agent answers from the same list
 * the process panel shows, and stops through the same supervisor the panel's button uses — one path, whichever way
 * the request arrived.
 *
 * The listing carries a title, a kind, a state and an id. Never a pid, a working directory or an environment: the id
 * is the handle, and it is only good for a stop on this node.
 *
 * A terminal is listed but not stoppable here. A shell is the person's own; closing one is theirs to do, from the
 * terminal card, and an agent that could close it could end what they were typing.
 */

const KIND_LABEL: Record<WorkView["kind"], string> = {
  background: "việc nền",
  command: "lệnh",
  task: "task",
  terminal: "terminal",
  job: "package job",
};

const STATE_LABEL: Record<WorkView["state"], string> = {
  queued: "đang chờ",
  running: "đang chạy",
  done: "xong",
  failed: "không xong",
  stopped: "đã dừng",
  interrupted: "bị gián đoạn",
};

/** This list is of this machine alone, and an empty one must not read as "nothing is running anywhere". */
const ELSEWHERE = "Work on another machine is seen, and stopped, with where_is_work.";

function describe(view: WorkView): string {
  const place = view.position === undefined ? "" : ` (thứ ${String(view.position)} trong hàng chờ)`;
  const agent = view.agent === undefined ? "" : ` · ${view.agent}${view.waitsFor === undefined ? "" : ` (chờ ${view.waitsFor} xong mới bắt đầu)`}`;
  return `- ${view.workId} · ${KIND_LABEL[view.kind]}${agent} · ${STATE_LABEL[view.state]}${place} · ${view.title}`;
}

export function createWorkTools(input: {
  /** The conversation this turn belongs to, which the listing looks at first. */
  conversationId?: string;
  supervisor?: () => WorkSupervisor;
  /** Puts the question which job is meant on the screen, with the jobs to choose from. Undefined while it is there already. */
  ask?: () => { text: string; question?: Record<string, unknown> } | undefined;
}): ToolDefinition[] {
  const supervisor = input.supervisor ?? nodeWork;
  return [
    {
      name: "list_work",
      label: "Xem việc đang chạy",
      description:
        "List the work running on this node: background requests, commands you ran, task workers, terminals and package jobs. " +
        "Use it when the user asks what is still running or wants to stop something. Each line has an id to pass " +
        "to stop_work. By default only this conversation's work is listed.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          scope: {
            type: "string",
            enum: ["conversation", "node"],
            description: "conversation (default) for this conversation's work, node for everything on this node.",
          },
          includeFinished: { type: "boolean", description: "Also list background work that ended recently." },
        },
      },
      promptSnippet: "list_work — what is running on this node, with ids to stop",
      execute: async (params: Record<string, unknown>): Promise<{ text: string }> => {
        const whole = params.scope === "node" || input.conversationId === undefined;
        const work = supervisor().list({
          ...(whole ? {} : { conversationId: input.conversationId }),
          includeFinished: params.includeFinished === true,
        });
        const limit = supervisor().backgroundLimit();
        if (work.length === 0) {
          return { text: `${whole ? "Nothing is running on this node." : "Nothing is running for this conversation on this node."} ${ELSEWHERE}` };
        }
        return {
          text: [`Background limit: ${String(limit)} at a time.`, ...work.map(describe)].join("\n"),
        };
      },
    },
    {
      name: "stop_work",
      label: "Dừng một việc đang chạy",
      description:
        "Request a stop for one exact id from list_work. If the target is unclear, omit workId to list " +
        "candidates without stopping anything, then ask which to cancel. Never use it to silence speech. A request is not " +
        "confirmation that work stopped. Users close terminals from their cards.",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { workId: { type: "string", description: "An exact id from list_work. Omit to ask which job." } },
      },
      promptSnippet: "stop_work — request a stop for one identified job",
      execute: async (params: Record<string, unknown>): Promise<{ text: string; hostCard?: Record<string, unknown> }> => {
        const workId = typeof params.workId === "string" ? params.workId.trim() : "";
        const work = supervisor();
        if (workId === "") {
          const candidates = work.list(input.conversationId === undefined ? {} : { conversationId: input.conversationId })
            .filter((view) => view.kind !== "terminal");
          const asked = candidates.length > 0 ? input.ask?.() : undefined;
          if (asked?.question !== undefined) {
            return {
              text: `No stop was requested: the person's words name no one job. The question is on their screen with this reply, so say no more than this: “${asked.text}”`,
              hostCard: asked.question,
            };
          }
          if (candidates.length > 0) {
            return { text: ["Ask which job to cancel. No stop was requested.", ...candidates.map(describe)].join("\n") };
          }
          return refused("NO_ACTIVE_WORK", "No active jobs to cancel here. No stop was requested. An exact workId is required to stop a job.", "Tell the user nothing is running here.");
        }
        if (work.list({ includeFinished: true }).some((view) => view.workId === workId && view.kind === "terminal")) {
          return refused("TERMINAL_NOT_STOPPABLE", `${workId} is a terminal; the user closes it from its card. No stop was requested.`, "Ask the user to close it from the card.");
        }
        const outcome = work.cancel(workId);
        switch (outcome) {
          case "requested":
            return { text: `Stop requested for ${workId}. Waiting for confirmation.` };
          case "stopped":
            return { text: `Stopped ${workId}.` };
          case "dequeued":
            return { text: `Removed ${workId} from the queue before it started.` };
          case "already-ended":
            return { text: `${workId} had already ended; nothing was stopped.` };
          case "failed":
            return refused("STOP_UNCONFIRMED", `Could not confirm a stop request for ${workId}.`, "Check its status with list_work before saying anything about it.", true);
          case "ambiguous":
            return refused("AMBIGUOUS_WORK", `More than one job has the id ${workId}. No stop was requested.`, "Ask the user which job to cancel.");
          case "unknown":
            return refused("UNKNOWN_WORK", `No running work on this machine has the id ${workId}; call list_work to see the current ids. ${ELSEWHERE}`, "Call list_work to see the current ids.");
        }
      },
    },
  ];
}
