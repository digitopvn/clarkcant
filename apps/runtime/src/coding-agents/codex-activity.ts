import { record, type AgentObserver, type AgentToolUpdate } from "./protocol.ts";

/**
 * Codex's items and plan, out of the app server's notifications: `item/started` and `item/completed` for each call,
 * `item/commandExecution/outputDelta` for a command's output as it comes, and `turn/plan/updated` for its list of steps.
 * Shapes as published with release 0.180.0 (`codex-rs/app-server-protocol/schema/json/v2`), read on 2026-12-24.
 * Reasoning is not the agent's words to the reader, and is left out.
 */

/** Enough of a long value to redact and cut afterwards. */
const MAX_READ = 32_000;

const word = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.slice(0, MAX_READ) : undefined);

const STATUS: Readonly<Record<string, AgentToolUpdate["status"]>> = {
  inProgress: "running", completed: "ok", failed: "failed", declined: "declined",
};

const integer = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) ? value : undefined);

/** The files a change names, where a moved one is written too. */
function changedPaths(changes: unknown): string[] {
  return (Array.isArray(changes) ? changes : []).flatMap((change) => {
    const { path, kind } = record(change);
    return [word(path), word(record(kind).move_path)].filter((value) => value !== undefined);
  });
}

function described(item: Record<string, unknown>): Omit<AgentToolUpdate, "id" | "status"> | undefined {
  switch (item.type) {
    case "commandExecution": {
      const target = word(item.command);
      return { tool: "command", name: "commandExecution", ...(target === undefined ? {} : { target }) };
    }
    case "fileChange": {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const files = changedPaths(changes);
      const added = changes.length > 0 && changes.every((change) => record(record(change).kind).type === "add");
      return { tool: added ? "write" : "edit", name: "fileChange", ...(files.length === 0 ? {} : { files }) };
    }
    case "mcpToolCall":
      return { tool: "mcp", name: `${word(item.server) ?? "?"}/${word(item.tool) ?? "?"}` };
    case "dynamicToolCall":
      return { tool: "other", name: word(item.tool) ?? "dynamicToolCall" };
    case "webSearch": {
      const target = word(item.query);
      return { tool: "web", name: "webSearch", ...(target === undefined ? {} : { target }) };
    }
    case "collabAgentToolCall": {
      const title = word(item.prompt);
      return { tool: "subagent", name: word(item.tool) ?? "collabAgentToolCall", ...(title === undefined ? {} : { title }) };
    }
    default:
      return undefined;
  }
}

export function codexActivity(observer: AgentObserver) {
  const commands = new Set<string>();
  return {
    item(item: Record<string, unknown>, phase: "started" | "completed"): void {
      const { id } = item;
      const what = described(item);
      if (typeof id !== "string" || what === undefined) return;
      if (what.tool === "command") commands.add(id);
      const exitCode = integer(item.exitCode);
      // A command that ran and failed still completes as an item.
      const reported = item.type === "webSearch" ? undefined : STATUS[String(item.status)];
      let status = reported ?? (phase === "started" ? "running" : "ok");
      if (status === "ok" && ((exitCode !== undefined && exitCode !== 0) || item.success === false)) status = "failed";
      const output = item.type === "commandExecution" ? word(typeof item.aggregatedOutput === "string" ? item.aggregatedOutput.slice(-MAX_READ) : undefined)
        : status === "failed" ? word(record(item.error).message) : undefined;
      const durationMs = integer(item.durationMs);
      observer.used({
        id, ...what, status,
        ...(output === undefined ? {} : { output }), ...(exitCode === undefined ? {} : { exitCode }),
        ...(durationMs === undefined || durationMs < 0 ? {} : { durationMs }),
      });
      if (phase === "completed") commands.delete(id);
    },
    outputDelta(params: Record<string, unknown>): void {
      const { itemId, delta } = params;
      if (typeof itemId !== "string" || typeof delta !== "string" || !commands.has(itemId)) return;
      observer.used({ id: itemId, tool: "command", name: "commandExecution", outputDelta: delta.slice(-MAX_READ) });
    },
    plan(params: Record<string, unknown>): void {
      if (!Array.isArray(params.plan)) return;
      observer.planned(params.plan.flatMap((entry) => {
        const { step, status } = record(entry);
        const text = word(step);
        return text === undefined ? [] : [{ text, status: status === "completed" ? "completed" : status === "inProgress" ? "in-progress" : "pending" }];
      }));
    },
  };
}
