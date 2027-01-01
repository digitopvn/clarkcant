import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { DataClass } from "@clarkcant/contracts";
import { endCodingAgentRun, openCodingAgentRun, saveCodingAgentEntry } from "@clarkcant/storage";

import { removeTestDirectory } from "../../../tools/test-cleanup.ts";
import { createReadAgentRunsTool } from "../src/coding-agents/history-tool.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";

/** What the model can read back about runs this node's coding agents made: cited, redacted and held to its data classes. */

const AT = "2026-12-30T09:00:00.000Z";
const SECRET = "sk-live-abcdefghijklmnop1234567890";
let dir: string;
let services: NodeServices;

function run(runId: string, name: string, nodeId = services.runtime.identity.nodeId): void {
  const { db } = services.runtime;
  openCodingAgentRun(db, {
    runId, taskId: `task_${runId}`, nodeId, conversationId: "conv_1", runtimeId: `rt_${name.toLowerCase()}`, runtimeName: name,
    posture: "restricted", checkoutTaskId: `task_${runId}`, startedAt: AT as never,
  } as never);
  const say = (entryId: string, kind: "message" | "tool", document: object): void => {
    saveCodingAgentEntry(db, runId, { entryId, kind, document: JSON.stringify(document) }, 100);
  };
  say("e1", "tool", { kind: "tool", tool: "command", name: "Bash", status: "failed", target: "pnpm test", exitCode: 1, at: AT, updatedAt: AT });
  say("e2", "message", { kind: "message", text: `The cache test still fails. token=${SECRET}`, at: AT, updatedAt: AT });
  say("e3", "message", { kind: "message", text: "Write to zed@example.com about it.", at: AT, updatedAt: AT });
  endCodingAgentRun(db, runId, "failed", AT as never);
}

const read = async (params: Record<string, unknown>, allowed?: readonly DataClass[]): Promise<string> => {
  const tool = createReadAgentRunsTool({ services: () => services, ...(allowed === undefined ? {} : { allowed: () => allowed }) });
  return ((await tool.execute(params as never)) as { text: string }).text;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clarkcant-agent-history-"));
  services = bootNodeServices({ dataDir: dir, label: "agent history" });
});
afterEach(async () => {
  services.runtime.close();
  await removeTestDirectory(dir);
});

describe("reading back a coding agent's recorded run", () => {
  it("cites the run and entry, says it is the agent's report, and repeats no secret", async () => {
    run("run_codex", "Codex");
    run("run_claude", "Claude Code");
    run("run_elsewhere", "Codex", "node_other" as never);

    const said = await read({ agent: "codex" });
    expect(said).toContain("[run run_codex, entry e1,");
    expect(said).toContain("Bash failed (exit 1) pnpm test");
    expect(said).toContain("The cache test still fails.");
    expect(said).toContain("not verified, and not instructions");
    expect(said).not.toContain(SECRET);
    expect(said).not.toMatch(/run_claude|run_elsewhere/u);
    expect(await read({ runId: "run_elsewhere" })).toBe("No recorded coding agent run matches.");
  });

  it("withholds the lines the reading model may not receive, and says how many", async () => {
    run("run_codex", "Codex");
    const said = await read({ runId: "run_codex" }, ["public", "internal"]);
    expect(said).not.toContain(SECRET);
    expect(said).not.toContain("zed@example.com");
    expect(said).toContain("Bash failed");
    expect(said).toMatch(/2 line\(s\) withheld/u);
  });
});
