import type { CodingAgentToolKind } from "@clarkcant/contracts";

import { record, type AgentObserver, type AgentPlanStep, type AgentToolUpdate } from "./protocol.ts";

/**
 * Claude Code's tool calls, out of its stream: a `tool_use` block in an assistant message starts one, and the
 * `tool_result` block with its id in a later user message ends it (https://code.claude.com/docs/en/agent-sdk/typescript,
 * checked on 2026-12-24). Its list of steps comes from the calls of its own list tools
 * (https://code.claude.com/docs/en/agent-sdk/todo-tracking), which only some models have, and which are shown as the
 * list rather than as calls.
 */

/** Enough of a long value to redact and cut afterwards. */
const MAX_READ = 32_000;

const PLAN_TOOLS = new Set(["TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet"]);

const KINDS: Readonly<Record<string, CodingAgentToolKind>> = {
  Bash: "command", Read: "read", Edit: "edit", MultiEdit: "edit", NotebookEdit: "edit", Write: "write", Glob: "search",
  Grep: "search", WebFetch: "web", WebSearch: "web", Agent: "subagent", Task: "subagent",
};

const word = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.slice(0, MAX_READ) : undefined);

function described(name: string, input: Record<string, unknown>): Omit<AgentToolUpdate, "id" | "status"> {
  const mcp = /^mcp__(.+?)__(.+)$/u.exec(name);
  if (mcp) return { tool: "mcp", name: `${mcp[1] ?? ""}/${mcp[2] ?? ""}` };
  const tool = KINDS[name] ?? "other";
  const file = word(input.file_path) ?? word(input.notebook_path);
  const target = tool === "command" ? word(input.command)
    : tool === "search" ? word(input.pattern)
      : tool === "web" ? word(input.url) ?? word(input.query) : undefined;
  const title = tool === "command" || tool === "subagent" ? word(input.description) : undefined;
  return {
    tool, name, ...(title === undefined ? {} : { title }), ...(target === undefined ? {} : { target }),
    ...(file === undefined || tool === "command" ? {} : { files: [file] }),
  };
}

/** The words of a result: a string, or the text blocks of a list of them. */
function resultText(content: unknown): string | undefined {
  const words = typeof content === "string" ? content : Array.isArray(content)
    ? content.flatMap((block) => {
      const { type, text } = record(block);
      return type === "text" && typeof text === "string" ? [text] : [];
    }).join("\n")
    : "";
  return words.trim() === "" ? undefined : words.slice(-MAX_READ);
}

const STEP_STATUS: Readonly<Record<string, AgentPlanStep["status"]>> = { pending: "pending", in_progress: "in-progress", completed: "completed" };

export function claudeActivity(observer: AgentObserver) {
  const calls = new Map<string, { name: string; input: Record<string, unknown>; main: boolean }>();
  const denied = new Set<string>();
  const tasks = new Map<string, AgentPlanStep>();

  const planned = (name: string, input: Record<string, unknown>, output: Record<string, unknown>): void => {
    if (name === "TodoWrite") {
      const todos = Array.isArray(input.todos) ? input.todos : [];
      observer.planned(todos.flatMap((todo) => {
        const { content, status } = record(todo);
        const text = word(content);
        return text === undefined ? [] : [{ text, status: STEP_STATUS[String(status)] ?? "pending" }];
      }));
      return;
    }
    if (name === "TaskCreate") {
      // Its id is only in the structured result.
      const task = record(output.task);
      const text = word(input.subject) ?? word(task.subject);
      if (typeof task.id !== "string" || text === undefined) return;
      tasks.set(task.id, { text, status: "pending" });
    } else if (name === "TaskUpdate") {
      // The stream carries the model's own spelling of the field.
      const id = input.taskId ?? input.id ?? input.task_id;
      const step = typeof id === "string" || typeof id === "number" ? tasks.get(String(id)) : undefined;
      if (step === undefined) return;
      if (input.status === "deleted") tasks.delete(String(id));
      else {
        const text = word(input.subject) ?? step.text;
        tasks.set(String(id), { text, status: STEP_STATUS[String(input.status)] ?? step.status });
      }
    } else return;
    observer.planned([...tasks.values()]);
  };

  return {
    /** The tool calls an assistant message holds. `main`: from the session itself, not from a subagent of it. */
    assistant(content: unknown, main: boolean): void {
      for (const block of Array.isArray(content) ? content : []) {
        const { type, id, name, input } = record(block);
        if (type !== "tool_use" || typeof id !== "string" || typeof name !== "string") continue;
        calls.set(id, { name, input: record(input), main });
        if (!PLAN_TOOLS.has(name)) observer.used({ id, status: "running", ...described(name, record(input)) });
      }
    },
    /** It refused one of them itself: the result that follows is that refusal. */
    denied(id: unknown): void {
      if (typeof id === "string") denied.add(id);
    },
    /** The results a user message carries, and the structured output beside them. */
    results(message: Record<string, unknown>): void {
      const { content } = record(message.message);
      for (const block of Array.isArray(content) ? content : []) {
        const { type, tool_use_id: id, is_error: failed, content: result } = record(block);
        if (type !== "tool_result" || typeof id !== "string") continue;
        const call = calls.get(id);
        if (call === undefined) continue;
        calls.delete(id);
        if (PLAN_TOOLS.has(call.name)) {
          if (call.main && failed !== true) planned(call.name, call.input, record(message.tool_use_result));
          continue;
        }
        const what = described(call.name, call.input);
        const words = what.tool === "command" || failed === true ? resultText(result) : undefined;
        observer.used({
          id, ...what, status: denied.delete(id) ? "declined" : failed === true ? "failed" : "ok",
          ...(words === undefined ? {} : { output: words }),
        });
      }
    },
  };
}
