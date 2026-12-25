import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { attachNodeWork } from "../src/bootstrap/work-bootstrap.ts";
import { handleRequest } from "../src/gateway.ts";
import { bootNodeServices, type NodeServices } from "../src/services.ts";
import type { TerminalInfo } from "../src/terminal-sessions.ts";
import { configureNodeWork, createWorkSupervisor, nodeWork, type WorkSupervisor } from "../src/work-supervisor.ts";

/**
 * A terminal stays in the work list after its command ends, so it can be stopped. The list says which ones have nothing
 * running in them, so a count of what is being done does not include an empty shell.
 */

let dir: string;
let services: NodeServices;
let previous: WorkSupervisor;

const terminal = (terminalId: string, running: TerminalInfo["running"]): TerminalInfo => ({
  terminalId,
  title: "zsh",
  cwd: "/tmp",
  shell: "/bin/zsh",
  integration: "osc133",
  status: "running",
  exitCode: null,
  startedAt: "2026-12-24T10:00:00.000Z",
  lastActivityAt: "2026-12-24T10:00:00.000Z",
  running,
  cols: 80,
  rows: 24,
  driver: null,
  confined: true,
});

beforeEach(() => {
  previous = nodeWork();
  configureNodeWork(createWorkSupervisor({ backgroundLimit: () => 1 }));
  dir = mkdtempSync(join(tmpdir(), "clarkcant-work-terminals-"));
  services = bootNodeServices({ dataDir: dir, label: "test node" });
  attachNodeWork({ services, env: {}, envLoaded: [] });
  services.terminals = {
    ...services.terminals,
    list: () => [terminal("busy", { command: "pnpm build", startedAt: "2026-12-24T10:00:01.000Z" }), terminal("waiting", null)],
  };
});

afterEach(() => {
  configureNodeWork(previous);
  services.runtime.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("terminals in the work list", () => {
  it("marks a shell waiting at its prompt as idle, and one with a command in it not", async () => {
    const response = await handleRequest(
      { services, now: () => "2026-12-24T10:00:02.000Z" },
      {
        method: "GET",
        path: "/work",
        query: {},
        headers: { authorization: `Bearer ${services.runtime.identity.localToken}` },
        body: "",
      },
    );
    const work = (response.body as { work: { workId: string; title: string; idle?: boolean }[] }).work;

    expect(work.find((entry) => entry.workId === "busy")).toMatchObject({ title: "pnpm build" });
    expect(work.find((entry) => entry.workId === "busy")?.idle).toBeUndefined();
    expect(work.find((entry) => entry.workId === "waiting")).toMatchObject({ idle: true });
  });
});
