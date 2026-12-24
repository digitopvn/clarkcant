import type { CodingAgentToolKind } from "@clarkcant/contracts";

import { record, type AgentObserver, type AgentPlanStep, type AgentToolUpdate } from "./protocol.ts";

/**
 * Antigravity's tool calls, out of the protocol's `tool_call` and `tool_call_update` updates. It names each call by its
 * own tool and gives that tool's arguments as `rawInput`, and it keeps its list of steps with its `update_steps` tool,
 * which is shown as the list and not as a call. Its question tool is the session's to answer. The protocol is
 * https://antigravity.google/docs/ide/extensions/acp; the tool names and fields are what release 1.6.4 sends.
 */

/** Enough of a long value to redact and cut afterwards. */
const MAX_READ = 32_000;

const BY_NAME: Readonly<Record<string, CodingAgentToolKind>> = {
  run_command: "command", read_file: "read", write_file: "write", edit_file: "edit", search_web: "web",
  invoke_subagent: "subagent", call_mcp_tool: "mcp",
};
/** For a tool not named above, the kind the protocol gives it. `execute` is left out: many of its tools run no command. */
const BY_KIND: Readonly<Record<string, CodingAgentToolKind>> = {
  read: "read", edit: "edit", delete: "edit", move: "edit", search: "search", fetch: "web",
};
const STATUS: Readonly<Record<string, AgentToolUpdate["status"]>> = {
  pending: "running", in_progress: "running", completed: "ok", failed: "failed",
};
const STEP_STATUS: Readonly<Record<string, AgentPlanStep["status"]>> = { done: "completed", in_progress: "in-progress" };

const word = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.slice(0, MAX_READ) : undefined);

/** The files a call is about, as the protocol's `locations` name them. */
export function locatedFiles(call: Record<string, unknown>): string[] {
  return (Array.isArray(call.locations) ? call.locations : []).flatMap((location) => word(record(location).path) ?? []);
}

function described(name: string, call: Record<string, unknown>): Omit<AgentToolUpdate, "id" | "status"> {
  const input = record(call.rawInput ?? call.args);
  const tool = BY_NAME[name] ?? BY_KIND[String(call.kind)] ?? "other";
  if (tool === "mcp") return { tool, name: `${word(input.ServerName) ?? "?"}/${word(input.ToolName) ?? "?"}` };
  const target = tool === "command" ? word(input.CommandLine)
    : tool === "web" ? word(input.query) ?? word(input.url)
      : tool === "search" ? word(input.query) ?? word(input.Query) ?? word(input.Pattern) : undefined;
  const title = tool === "command" ? word(input.toolSummary)
    : tool === "subagent" ? word(input.Role) ?? word(input.Prompt) : undefined;
  const located = tool === "read" || tool === "edit" || tool === "write" ? locatedFiles(call) : [];
  return {
    tool, name, ...(title === undefined ? {} : { title }), ...(target === undefined ? {} : { target }),
    ...(located.length === 0 ? {} : { files: located }),
  };
}

/** What a call gave back: a command's output and exit code, or the words of why a call failed. */
function result(call: Record<string, unknown>, tool: CodingAgentToolKind, failed: boolean): { output?: string; exitCode?: number } {
  const raw = call.rawOutput;
  const { output, exit_code: code } = record(raw);
  const words = typeof raw === "string" ? (tool === "command" || failed ? raw : undefined) : typeof output === "string" ? output : undefined;
  const said = word(words?.slice(-MAX_READ).replaceAll("\r\n", "\n"));
  return {
    ...(said === undefined ? {} : { output: said }),
    ...(typeof code === "number" && Number.isSafeInteger(code) ? { exitCode: code } : {}),
  };
}

export function agyActivity(observer: AgentObserver) {
  const named = new Map<string, string>();
  const declined = new Set<string>();

  const planned = (input: Record<string, unknown>): void => {
    if (!Array.isArray(input.steps)) return;
    observer.planned(input.steps.flatMap((step) => {
      const { title, status } = record(step);
      const text = word(title);
      return text === undefined ? [] : [{ text, status: STEP_STATUS[String(status)] ?? "pending" }];
    }));
  };

  return {
    /** A call, when it starts and each time more is said of it. */
    call(update: Record<string, unknown>): void {
      const { toolCallId: id } = update;
      if (typeof id !== "string") return;
      const name = word(update.name) ?? named.get(id);
      if (name === undefined || name === "ask_question") return;
      named.set(id, name);
      if (name === "update_steps") {
        if (update.status !== "failed") planned(record(update.rawInput ?? update.args));
        return;
      }
      const what = described(name, update);
      let status = STATUS[String(update.status)];
      const back = result(update, what.tool, status === "failed");
      // A command that ran and failed is still reported as completed.
      if (status === "ok" && back.exitCode !== undefined && back.exitCode !== 0) status = "failed";
      if (declined.has(id) && status !== "running") status = "declined";
      observer.used({ id, ...what, ...(status === undefined ? {} : { status }), ...back });
    },
    /** The person, or the run, said no to this one: the failure that follows is that. */
    declined(id: unknown): void {
      if (typeof id === "string") declined.add(id);
    },
  };
}
